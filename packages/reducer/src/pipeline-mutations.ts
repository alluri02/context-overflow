import { isDeepStrictEqual } from "node:util";
import {
  NoiseResultSchema,
  OptimizationResultSchema,
  PipelineClassificationEnvelopeSchema,
  PreparationRootSchema,
  SourceError,
  WorkflowClassificationSchema,
  hashText,
  type ExplicitSourceScope,
  type IntakeOutput,
  type NoiseResult,
  type OptimizationResult,
  type PreparationRoot,
  type RestorationChoice,
  type WorkflowClassification,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import type { ContentStore } from "@context-overflow/retrieval";
import { evaluateConflict, evaluateDeterministicConflict } from "./conflict.js";
import { evaluateGap } from "./gap.js";
import { buildPlan, header } from "./plan.js";
import {
  persistReductionPlan,
  type ValidatedPreparation,
} from "./pipeline.js";
import { caseHandleFor, checkRoot, createPipelinePreparationRoot } from "./records.js";
import {
  createCompressionMetadata,
  makeEvaluations,
  type OptimizationCompositionInput,
} from "./optimize.js";

function preservedScope(root: PreparationRoot): ExplicitSourceScope | undefined {
  return root.schemaVersion === 3 || root.schemaVersion === 4 ? root.scope : undefined;
}

function preservedRestorations(root: PreparationRoot): readonly RestorationChoice[] {
  return root.schemaVersion === 2 || root.schemaVersion === 3 || root.schemaVersion === 4
    ? root.restorations ?? []
    : [];
}

function rebaseRestorations(
  root: Extract<PreparationRoot, { schemaVersion: 4 }>,
  restorations: readonly RestorationChoice[],
): Extract<PreparationRoot, { schemaVersion: 4 }> {
  if (restorations.length === 0) return root;
  const rebased: RestorationChoice[] = [];
  let parent = caseHandleFor(root);
  for (const restoration of restorations) {
    const next = { ...restoration, fromCaseHandle: parent };
    rebased.push(next);
    parent = caseHandleFor(PreparationRootSchema.parse({ ...root, restorations: rebased }));
  }
  return PreparationRootSchema.parse({ ...root, restorations: rebased }) as Extract<PreparationRoot, { schemaVersion: 4 }>;
}

function rootMatches(
  preparation: ValidatedPreparation,
  intake: IntakeOutput,
  classification: WorkflowClassification,
): boolean {
  return preparation.root.schemaVersion === 4
    && isDeepStrictEqual(preparation.root.intake, intake)
    && isDeepStrictEqual(preparation.root.classification, classification);
}

/**
 * Rebuild a pipeline preparation while carrying forward only the root's
 * verified scope and restoration history. A v1 root is intentionally migrated
 * to a fresh v4 root without inventing scope or restoration state.
 */
export async function preparePipelineMutation(
  current: ValidatedPreparation,
  intake: IntakeOutput,
  classification: WorkflowClassification,
  store: ContentStore,
  candidate: ValidatedPreparation = current,
): Promise<ValidatedPreparation> {
  WorkflowClassificationSchema.parse(classification);
  if (rootMatches(candidate, intake, classification)) return candidate;

  const root = createPipelinePreparationRoot(
    intake,
    classification,
    candidate.root.options,
    utf8EstimateTokenizer,
    preservedScope(candidate.root),
  );
  const nextRoot = rebaseRestorations(root, preservedRestorations(candidate.root));
  checkRoot(nextRoot, utf8EstimateTokenizer);
  return persistReductionPlan(buildPlan(nextRoot, utf8EstimateTokenizer), store, utf8EstimateTokenizer);
}

function originalTextFor(
  root: Extract<PreparationRoot, { schemaVersion: 4 }>,
  preparation: ValidatedPreparation,
): string {
  return [
    header(root, preparation.caseHandle, preparation.document.context.warnings, preparation.document.context.readiness),
    ...root.intake.sources.flatMap(({ artifact }) => [
      `\nSource ${artifact.id} (${artifact.type}); original utf8 bytes=${artifact.byteLength}; retrieve blob:${artifact.hash}\n`,
      artifact.content,
      `\nEnd source ${artifact.id}\n`,
    ]),
  ].join("");
}


function noiseFor(
  input: OptimizationCompositionInput,
  preparation: ValidatedPreparation,
): NoiseResult {
  if (preparation.root.schemaVersion !== 4) {
    throw new SourceError("Pipeline mutation preparation did not produce a v4 root.");
  }
  const root = preparation.root;
  if (!isDeepStrictEqual(root.intake, input.intake)
    || !isDeepStrictEqual(root.classification, input.classification)) {
    throw new SourceError("Pipeline mutation preparation is not bound to the active intake and classification.");
  }
  const originalText = originalTextFor(root, preparation);
  return NoiseResultSchema.parse({
    originalInputBinding: {
      task: root.task,
      sources: root.intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash })),
    },
    canonicalPreparationBinding: {
      caseHandle: preparation.caseHandle,
      preparedTextHash: hashText(preparation.document.context.preparedText),
    },
    preparedContext: preparation.document,
    reducedTextHash: hashText(preparation.document.context.preparedText),
    cqEvaluations: makeEvaluations(preparation.document.context.transformations, input.originalAnalysis, root.scope !== undefined),
    compression: createCompressionMetadata(originalText, preparation.document, input.originalAnalysis, root),
  });
}

export async function optimizePipelineFromPreparation(
  input: OptimizationCompositionInput,
  preparation: ValidatedPreparation,
): Promise<OptimizationResult> {
  WorkflowClassificationSchema.parse(input.classification);
  if (input.classificationEnvelope !== undefined) {
    PipelineClassificationEnvelopeSchema.parse(input.classificationEnvelope);
  }
  const noise = noiseFor(input, preparation);
  const gap = evaluateGap({
    originalAnalysis: input.originalAnalysis,
    noise,
    evidenceContract: input.evidenceContract,
    ...(input.classificationEnvelope === undefined ? {} : { classificationEnvelope: input.classificationEnvelope }),
  });
  const conflict = evaluateConflict({
    originalAnalysis: input.originalAnalysis,
    noise,
    ...(input.classificationEnvelope === undefined ? {} : { classificationEnvelope: input.classificationEnvelope }),
  });
  const legacyConflict = evaluateDeterministicConflict({
    originalAnalysis: input.originalAnalysis,
    noise,
    ...(input.classificationEnvelope === undefined ? {} : { classificationEnvelope: input.classificationEnvelope }),
  });
  const result = OptimizationResultSchema.parse({
    classification: input.classification,
    evidenceContract: input.evidenceContract,
    ...(input.classificationEnvelope === undefined ? {} : { classificationEnvelope: input.classificationEnvelope }),
    originalAnalysis: input.originalAnalysis,
    noise,
    gapEvaluations: gap.gapEvaluations,
    gapFindings: gap.gapFindings,
    conflictEvaluations: [
      ...conflict.conflictEvaluations,
      ...legacyConflict.conflictEvaluations,
    ],
    conflictFindings: [
      ...conflict.conflictFindings,
      ...legacyConflict.conflictFindings,
    ],
    orderedStageOutcomes: [
      "classify",
      "analyze",
      "optimize-noise",
      "optimize-gap",
      "optimize-conflict",
    ],
  });
  return result;
}
