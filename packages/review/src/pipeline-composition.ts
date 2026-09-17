import {
  adaptBinaryWorkflowClassification,
  BinaryWorkflowClassificationSchema,
  hashText,
  type AuthorizedSourceComparison,
  type ClassificationInput,
  type ExplicitSourceScope,
  type EvidenceCoverageV2Identity,
  type IntakeOutput,
  type OriginalAnalysis,
  type ProjectionBinding,
  PipelinePolicyIdentitySchema,
  type BinaryWorkflowClassification,
  type ReductionOptions,
} from "@context-overflow/core";
import { classifyWorkflow } from "@context-overflow/classifiers";
import {
  optimizePipeline,
  optimizePipelineFromPreparation,
  preparePipelineContext,
  type OptimizationCompositionInput,
} from "@context-overflow/reducer";
import type { ValidatedPreparation } from "@context-overflow/reducer";
import type { ReviewStore } from "@context-overflow/retrieval";
import {
  runContextPipeline,
  type ContextPipelineAssessment,
  type ContextPipelineDependencies,
  type ContextPipelineProjectionFactory,
} from "./context-pipeline.js";
import type { ValidatedReview } from "./workflow.js";
import { protectEvidence } from "./stages/protect.js";
import { verifyEvidenceIntegrity } from "./stages/verify.js";
import { scoreWithLegacySufficiency } from "./legacy-score.js";

export const BINARY_PIPELINE_POLICY = PipelinePolicyIdentitySchema.parse({
  classifierVersion: "binary-workflow-rules-v2",
  analysisVersion: "analysis-v1",
  reductionPolicy: { id: "reversible", version: "v1" },
  protectionVersion: "evidence-protection-v1",
  verificationVersion: "evidence-integrity-v1",
});

export async function evidenceCoverageIdentityFor(
  store: ReviewStore,
  preparation: ValidatedPreparation,
): Promise<EvidenceCoverageV2Identity> {
  const head = await store.readJournal("preparation", preparation.caseHandle);
  if (head === null || head.digest === null || head.revision < 1) {
    throw new TypeError("A persisted preparation epoch is required for Evidence Coverage v2.");
  }
  return {
    caseHandle: preparation.caseHandle,
    packageId: preparation.document.context.id,
    packageDigest: hashText(JSON.stringify(preparation.document)),
    payloadDigest: hashText(preparation.document.context.preparedText),
    preparationRevision: head.revision,
    preparationDigest: head.digest,
  };
}

export interface ReviewPipelineDependencyOptions {
  readonly scope?: ExplicitSourceScope;
  readonly classification?: BinaryWorkflowClassification;
  readonly preparation?: ValidatedPreparation;
}

export function createReviewPipelineDependencies(
  store: ReviewStore,
  options: ReviewPipelineDependencyOptions = {},
): ContextPipelineDependencies {
  function boundedAnalysisForOptimization(analysis: OriginalAnalysis): OriginalAnalysis {
    const projection = analysis.projection;
    if (projection === undefined) return analysis;
    let remainingDiagnosticReferences = 128;
    const diagnostics = {
      ...projection.diagnostics,
      sources: projection.diagnostics.sources.map((source) => {
        const failures = [];
        for (const failure of source.failures) {
          if (remainingDiagnosticReferences <= 1) break;
          const evidenceIds = failure.evidenceIds.slice(0, remainingDiagnosticReferences - 1);
          if (evidenceIds.length === 0) continue;
          failures.push({ ...failure, evidenceIds });
          remainingDiagnosticReferences -= evidenceIds.length + 1;
        }
        return { ...source, failures };
      }),
    };
    const exactMatches = projection.sourceMatches.exactContentMatches;
    const matchLimit = Math.max(0, 128 - exactMatches.length);
    const matches = projection.sourceMatches.matches.slice(0, matchLimit);
    const unmatchedEvidenceIds = projection.sourceMatches.unmatchedEvidenceIds
      .slice(0, Math.max(0, matchLimit - matches.length));
    return {
      ...analysis,
      projection: {
        ...projection,
        diagnostics,
        sourceMatches: {
          ...projection.sourceMatches,
          matches,
          unmatchedEvidenceIds,
        },
      },
    };
  }

  return {
    classifier: {
      async classify(input: ClassificationInput, cancellation) {
        cancellation.signal.throwIfAborted();
        if (options.classification !== undefined) {
          return BinaryWorkflowClassificationSchema.parse(options.classification);
        }
        const classification = classifyWorkflow({
          request: input.task,
          sources: input.intake.sources.map(({ artifact }) => ({
            id: artifact.id,
            name: artifact.name,
            content: artifact.content,
            hash: artifact.hash,
          })),
        });
        cancellation.signal.throwIfAborted();
        return BinaryWorkflowClassificationSchema.parse(classification);
      },
    },
    optimizer: {
      async optimize(input, cancellation) {
        cancellation.signal.throwIfAborted();
        const compositionInput: OptimizationCompositionInput = {
          ...input,
          store,
          ...(options.scope === undefined ? {} : { scope: options.scope }),
        };
        const boundedInput = {
          ...compositionInput,
          originalAnalysis: boundedAnalysisForOptimization(compositionInput.originalAnalysis),
        };
        const result = options.preparation === undefined
          ? await optimizePipeline(boundedInput, { signal: cancellation.signal })
          : await optimizePipelineFromPreparation(boundedInput, options.preparation);
        cancellation.signal.throwIfAborted();
        return { ...result, originalAnalysis: input.originalAnalysis };
      },
    },
    protector: { protect: protectEvidence },
    verifier: { verify: verifyEvidenceIntegrity },
    score: { score: scoreWithLegacySufficiency },
  };
}

export interface ReviewPipelinePreparationOptions {
  readonly projection?: ProjectionBinding;
  readonly projectionFactory?: ContextPipelineProjectionFactory;
  readonly exactSourceBlocks?: readonly string[];
  readonly authorizedSourceComparisons?: readonly AuthorizedSourceComparison[];
  readonly scope?: ExplicitSourceScope;
  readonly reductionOptions?: ReductionOptions;
  readonly anchorCaseHandle?: string;
}

export interface ReviewPipelinePreparationInput {
  readonly store: ReviewStore;
  readonly intake: IntakeOutput;
  readonly options: ReviewPipelinePreparationOptions;
  readonly signal?: AbortSignal;
}

export interface PreparedReviewPipeline {
  readonly assessment: ContextPipelineAssessment;
  readonly preparation: ValidatedPreparation;
}

export async function runReviewPipeline(
  input: ReviewPipelinePreparationInput,
): Promise<PreparedReviewPipeline> {
  const sourceTypes = Object.fromEntries(
    input.intake.sources.map(({ artifact }) => [artifact.id, artifact.type]),
  );
  const classificationInput: ClassificationInput = {
    intake: input.intake,
    task: input.intake.request,
    sourceTypes,
  };
  const binary = BinaryWorkflowClassificationSchema.parse(classifyWorkflow({
    request: input.intake.request,
    sources: input.intake.sources.map(({ artifact }) => ({
      id: artifact.id,
      name: artifact.name,
      content: artifact.content,
      hash: artifact.hash,
    })),
  }));
  const legacyClassification = adaptBinaryWorkflowClassification(binary);
  const preparation = await preparePipelineContext(
    input.intake,
    legacyClassification,
    input.store,
    input.options.reductionOptions,
    undefined,
    input.options.scope,
  );
  const dependencies = createReviewPipelineDependencies(input.store, {
    ...(input.options.scope === undefined ? {} : { scope: input.options.scope }),
    classification: binary,
    preparation,
  });
  const assessment: ContextPipelineAssessment = await runContextPipeline(
    {
      classificationInput,
      currentPolicy: BINARY_PIPELINE_POLICY,
      evidenceCoverageIdentity: await evidenceCoverageIdentityFor(input.store, preparation),
      ...(input.options.projection === undefined ? {} : { projection: input.options.projection }),
      ...(input.options.projectionFactory === undefined
        ? {}
        : { projectionFactory: input.options.projectionFactory }),
      ...(input.options.exactSourceBlocks === undefined ? {} : { exactSourceBlocks: input.options.exactSourceBlocks }),
      ...(input.options.authorizedSourceComparisons === undefined
        ? {}
        : { authorizedSourceComparisons: input.options.authorizedSourceComparisons }),
    },
    dependencies,
    { signal: input.signal ?? new AbortController().signal },
  );
  return { assessment, preparation };
}

export async function prepareReviewPipeline(
  input: ReviewPipelinePreparationInput,
): Promise<ValidatedReview> {
  const { assessment } = await runReviewPipeline(input);
  const { startPipelineReview } = await import("./workflow.js");
  return startPipelineReview(input.store, assessment, input.signal, input.options.anchorCaseHandle);
}
