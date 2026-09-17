import {
  CompressionMetadataSchema,
  CqEvaluationSchema,
  NoiseResultSchema,
  FindingSchema,
  OriginalAnalysisSchema,
  OptimizationResultSchema,
  PipelineClassificationEnvelopeSchema,
  hashText,
  type CqEvaluation,
  type NoiseResult,
  type OptimizationInput,
  type OptimizationResult,
  type OriginalAnalysis,
  type PipelineClassificationEnvelope,
  type PreparedContext,
  type Tokenizer,
  type ExplicitSourceScope,
  utf8EstimateTokenizer,
  SourceError,
} from "@context-overflow/core";
import type { ContentStore } from "@context-overflow/retrieval";
import { buildPlan } from "./plan.js";
import { persistReductionPlan } from "./pipeline.js";
import { createPipelinePreparationRoot } from "./records.js";
import {
  evaluateConflict,
  evaluateDeterministicConflict,
  type ConflictResult,
  type DeterministicConflictResult,
} from "./conflict.js";
import { evaluateGap, type GapResult } from "./gap.js";

/**
 * The full optimizer remains a future composition boundary. S3a exposes the
 * canonical Noise operation independently so later stages can consume its
 * exact preparation and ledger without re-running reduction.
 */
export interface OptimizationWorker {
  optimize(input: OptimizationInput): Promise<OptimizationResult>;
}

export interface NoiseInput extends OptimizationInput {
  readonly store: ContentStore;
  readonly tokenizer?: Tokenizer;
  readonly scope?: ExplicitSourceScope;
}

export interface OptimizationCompositionInput extends NoiseInput {
  /**
   * The binary classifier payload is optional only for compatibility with the
   * existing normalized workflow fixture. When present, it is validated and
   * never converted into a fabricated multi-label classification.
   */
}

export interface OptimizationStageAdapters {
  readonly noise: (input: NoiseInput) => Promise<NoiseResult>;
  readonly gap: (input: {
    readonly originalAnalysis: OriginalAnalysis;
    readonly noise: NoiseResult;
    readonly evidenceContract?: OptimizationInput["evidenceContract"];
    readonly classificationEnvelope?: PipelineClassificationEnvelope;
  }) => GapResult | Promise<GapResult>;
  readonly conflict: (input: {
    readonly originalAnalysis: OriginalAnalysis;
    readonly noise: NoiseResult;
    readonly classificationEnvelope?: PipelineClassificationEnvelope;
  }) => ConflictResult | Promise<ConflictResult>;
  readonly legacyConflict: (input: {
    readonly originalAnalysis: OriginalAnalysis;
    readonly noise: NoiseResult;
    readonly classificationEnvelope?: PipelineClassificationEnvelope;
  }) => DeterministicConflictResult | Promise<DeterministicConflictResult>;
}

export interface OptimizationOptions {
  readonly signal?: AbortSignal;
  readonly stages?: Partial<OptimizationStageAdapters>;
}

const defaultOptimizationStages: OptimizationStageAdapters = {
  noise: prepareNoise,
  gap: evaluateGap,
  conflict: evaluateConflict,
  legacyConflict: evaluateDeterministicConflict,
};

function optimizationAbortError(): Error {
  const error = new Error("Optimization was cancelled.");
  error.name = "AbortError";
  return error;
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw optimizationAbortError();
}

function assertNoiseIdentity(expected: NoiseResult, actual: NoiseResult, stage: string): void {
  if (actual !== expected || JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${stage} stage mutated the Noise result.`);
  }
}

function validateGapResult(result: GapResult): GapResult {
  if (!result || typeof result !== "object") throw new TypeError("Gap stage returned a malformed result.");
  if (!NoiseResultSchema.safeParse(result.noise).success) {
    throw new TypeError("Gap stage returned a malformed Noise result.");
  }
  if (!Array.isArray(result.observations)) throw new TypeError("Gap stage returned malformed observations.");
  const gapEvaluations = CqEvaluationSchema.array().length(2).parse(result.gapEvaluations);
  if (gapEvaluations.some(({ category }) => category !== "gap")) {
    throw new TypeError("Gap stage returned a non-gap evaluation.");
  }
  const gapFindings = FindingSchema.array().parse(result.gapFindings);
  if (gapFindings.some(({ category, detectorId }) => category !== "gap" || (detectorId !== "CQ-03" && detectorId !== "CQ-06"))) {
    throw new TypeError("Gap stage returned a malformed finding.");
  }
  return { ...result, gapEvaluations: [gapEvaluations[0]!, gapEvaluations[1]!], gapFindings };
}

function validateConflictResult(result: ConflictResult): ConflictResult {
  if (!result || typeof result !== "object") throw new TypeError("Conflict stage returned a malformed result.");
  if (!NoiseResultSchema.safeParse(result.noise).success) {
    throw new TypeError("Conflict stage returned a malformed Noise result.");
  }
  if (!Array.isArray(result.observations)) throw new TypeError("Conflict stage returned malformed observations.");
  const conflictEvaluations = CqEvaluationSchema.array().length(1).parse(result.conflictEvaluations);
  if (conflictEvaluations[0]?.detectorId !== "CQ-07" || conflictEvaluations[0].category !== "conflict") {
    throw new TypeError("Conflict stage returned a non-CQ-07 evaluation.");
  }
  const conflictFindings = FindingSchema.array().parse(result.conflictFindings);
  if (conflictFindings.some(({ category, detectorId }) => category !== "conflict" || detectorId !== "CQ-07")) {
    throw new TypeError("Conflict stage returned a malformed finding.");
  }
  return { ...result, conflictEvaluations: [conflictEvaluations[0]!], conflictFindings };
}

function validateLegacyConflictResult(result: DeterministicConflictResult): DeterministicConflictResult {
  if (!result || typeof result !== "object") throw new TypeError("Legacy conflict stage returned a malformed result.");
  if (!NoiseResultSchema.safeParse(result.noise).success) {
    throw new TypeError("Legacy conflict stage returned a malformed Noise result.");
  }
  if (!Array.isArray(result.declarations)) throw new TypeError("Legacy conflict stage returned malformed declarations.");
  const conflictEvaluations = CqEvaluationSchema.array().length(1).parse(result.conflictEvaluations);
  if (conflictEvaluations[0]?.detectorId !== "legacy-conflict" || conflictEvaluations[0].category !== "conflict") {
    throw new TypeError("Legacy conflict stage returned a malformed evaluation.");
  }
  const conflictFindings = FindingSchema.array().parse(result.conflictFindings);
  if (conflictFindings.some(({ category, detectorId }) => category !== "conflict" || detectorId !== "legacy-conflict")) {
    throw new TypeError("Legacy conflict stage returned a malformed finding.");
  }
  return { ...result, conflictEvaluations: [conflictEvaluations[0]!], conflictFindings };
}

function validateClassificationEnvelope(
  input: OptimizationCompositionInput,
): void {
  const envelope = input.classificationEnvelope;
  if (envelope === undefined) return;
  const parsed = PipelineClassificationEnvelopeSchema.parse(envelope);
  const expectedTaskHash = input.intake.request === null ? null : hashText(input.intake.request);
  const expectedSources = input.intake.sources.map(({ artifact }) => ({ id: artifact.id, hash: artifact.hash }));
  if (parsed.binary.inputBinding.taskHash !== expectedTaskHash
    || JSON.stringify(parsed.binary.inputBinding.sourceBindings) !== JSON.stringify(expectedSources)
    || parsed.binary.inputBinding.taskHash !== input.originalAnalysis.task.hash
    || JSON.stringify(parsed.binary.inputBinding.sourceBindings.map(({ id, hash }) => ({ sourceId: id, hash })))
      !== JSON.stringify(input.originalAnalysis.sources)) {
    throw new Error("Binary classification envelope is not bound to the original intake and analysis.");
  }
}

export function canonicalEvaluations(result: OptimizationResult): readonly CqEvaluation[] {
  const evaluations = [
    ...result.noise.cqEvaluations.filter(({ category }) => category === "noise"),
    ...result.gapEvaluations,
    ...result.conflictEvaluations,
  ];
  const expected = ["CQ-01", "CQ-02", "CQ-04", "CQ-05", "CQ-03", "CQ-06", "CQ-07", "legacy-conflict"];
  if (evaluations.length !== expected.length
    || evaluations.some(({ detectorId }, index) => detectorId !== expected[index])) {
    throw new Error("Optimization result does not contain exactly one canonical evaluation per detector.");
  }
  return evaluations;
}

export type Transformation = PreparedContext["context"]["transformations"][number];

export function operationCategory(operation: Transformation["operation"]): "CQ-04" | "CQ-05" {
  return operation === "scope-omission" ? "CQ-05" : "CQ-04";
}

export function operationReason(operation: Transformation["operation"]): string {
  switch (operation) {
    case "collapse-repetition":
      return "Exact consecutive repetitions were folded by the canonical CQ-04 repetition policy.";
    case "fold-success":
      return "Explicit successful output was folded by the canonical CQ-04 success policy.";
    case "reduce-boilerplate":
      return "Unprotected boilerplate was folded by the canonical CQ-04 boilerplate policy.";
    case "scope-omission":
      return "Bytes outside the explicit source scope were omitted by the canonical scope policy.";
    case "restore":
      return "Restoration records are not reductions and cannot be reported as applied Noise operations.";
  }
}

export function makeEvaluation(
  detectorId: CqEvaluation["detectorId"],
  category: CqEvaluation["category"],
  outcome: CqEvaluation["outcome"],
  reasonCodes: string[],
  appliedTransformationIds: string[] = [],
  observedFactReferences: string[] = [],
): CqEvaluation {
  return CqEvaluationSchema.parse({
    detectorId,
    detectorVersion: "noise-v1",
    category,
    outcome,
    reasonCodes,
    findingIds: [],
    observedFactReferences,
    appliedTransformationIds,
  });
}

export function rangesOverlap(left: { artifactId: string; range: { utf16: { start: number; end: number } } }, right: typeof left): boolean {
  return left.artifactId === right.artifactId
    && left.range.utf16.start < right.range.utf16.end
    && right.range.utf16.start < left.range.utf16.end;
}

export function makeEvaluations(
  transformations: readonly Transformation[],
  analysis: OriginalAnalysis,
  hasExplicitScope: boolean,
): CqEvaluation[] {
  const reductions = transformations.filter((record) => record.operation !== "restore");
  const cq04 = reductions.filter((record) => operationCategory(record.operation) === "CQ-04");
  const cq05 = reductions.filter((record) => operationCategory(record.operation) === "CQ-05");
  const diagnosticSources = analysis.projection?.diagnostics.sources ?? [];
  const diagnosticFailures = diagnosticSources.flatMap((source) => source.failures);
  const diagnosticOperations = reductions.filter((record) =>
    record.operation === "fold-success"
      && record.affectedRanges.some((affected) =>
        diagnosticFailures.some((failure) => failure.citations.some((citation) => rangesOverlap(affected, citation)))));
  const unsafeRepetitions = (analysis.projection?.repetition.candidates ?? [])
    .filter((candidate) => !candidate.foldable);
  const sourceMatches = analysis.projection?.sourceMatches;
  const exactMatches = sourceMatches?.exactContentMatches ?? [];
  const coverageTruncated = sourceMatches?.coverage?.truncated ?? false;
  const exactCoverageTruncated = sourceMatches?.exactContentCoverage?.truncated ?? false;
  const cq01Outcome = sourceMatches === undefined || sourceMatches.unavailable
    ? "insufficient-evidence"
    : exactMatches.length > 0
      ? "detected"
      : sourceMatches.status === "ambiguous" || coverageTruncated
        ? "insufficient-evidence"
        : sourceMatches.status === "unique"
          ? "detected"
          : "not-detected";
  const cq01Reasons = sourceMatches === undefined || sourceMatches.unavailable
    ? ["source-match-unavailable"]
    : exactMatches.length > 0
      ? ["exact-content-match", ...(exactCoverageTruncated ? ["exact-content-coverage-truncated"] : []), ...(coverageTruncated ? ["coverage-truncated"] : [])]
      : sourceMatches.status === "ambiguous"
        ? ["ambiguous-source-association", ...(coverageTruncated ? ["coverage-truncated"] : [])]
        : sourceMatches.status === "unique"
          ? ["name-only-source-association", ...(coverageTruncated ? ["coverage-truncated"] : [])]
          : ["no-source-match", ...(coverageTruncated ? ["coverage-truncated"] : [])];
  const cq01Facts = sourceMatches === undefined
    ? []
    : [
        ...sourceMatches.matches.map(({ evidenceId }) => evidenceId),
        ...sourceMatches.unmatchedEvidenceIds,
        ...sourceMatches.exactContentMatches.map(({ sourceId }) => sourceId),
      ];
  const diagnosticFacts = diagnosticFailures.flatMap((failure) => [
    failure.failureId,
    ...failure.evidenceIds,
  ]);
  const diagnosticIncomplete = diagnosticSources.some((source) => !source.complete);
  const diagnosticUnsupported = diagnosticSources.some((source) =>
    source.target === "unsupported" && source.failures.length > 0);
  const cq02Outcome = analysis.projection === undefined
    ? "not-evaluated"
    : diagnosticUnsupported
      ? "insufficient-evidence"
    : diagnosticIncomplete
      ? "insufficient-evidence"
      : diagnosticFailures.length === 0
        ? "not-detected"
        : diagnosticOperations.length > 0
          ? "detected"
          : "not-detected";
  const cq02Reasons = analysis.projection === undefined
    ? ["diagnostic-facts-unavailable"]
    : diagnosticUnsupported
      ? ["diagnostic-parser-unsupported"]
    : diagnosticIncomplete
      ? ["diagnostic-capture-incomplete"]
      : diagnosticFailures.length === 0
        ? ["no-distinct-failures"]
        : diagnosticOperations.length > 0
          ? ["applied-success-folding"]
          : ["no-diagnostic-focused-operation"];
  return [
    makeEvaluation("CQ-01", "noise", cq01Outcome, cq01Reasons, [], cq01Facts),
    makeEvaluation("CQ-02", "noise", cq02Outcome, cq02Reasons, diagnosticOperations.map((record) => record.id), diagnosticFacts),
    makeEvaluation(
      "CQ-04",
      "noise",
      cq04.length > 0 ? "detected" : unsafeRepetitions.length > 0 ? "not-applicable" : "not-detected",
      cq04.length > 0 ? ["applied"] : unsafeRepetitions.length > 0 ? ["unsafe-protected-evidence"] : ["no-applicable-operation"],
      cq04.map((record) => record.id),
    ),
    makeEvaluation(
      "CQ-05",
      "noise",
      cq05.length > 0 ? "detected" : "not-applicable",
      cq05.length > 0 ? ["applied"] : [hasExplicitScope ? "no-scope-omission" : "no-explicit-scope"],
      cq05.map((record) => record.id),
    ),
    makeEvaluation("CQ-03", "gap", "not-evaluated", ["deferred-s4a"]),
    makeEvaluation("CQ-06", "gap", "not-evaluated", ["deferred-s4a"]),
    makeEvaluation("CQ-07", "conflict", "not-evaluated", ["deferred-s5a"]),
    makeEvaluation("legacy-conflict", "conflict", "not-evaluated", ["deferred-s5b"]),
  ];
}

export function createCompressionMetadata(
  originalText: string,
  document: PreparedContext,
  analysis: OriginalAnalysis,
  root: Extract<import("@context-overflow/core").PreparationRoot, { schemaVersion: 4 }>,
): import("@context-overflow/core").CompressionMetadata {
  const transformations = document.context.transformations.filter((record) => record.operation !== "restore");
  const mappings = new Map(document.mappings
    .filter((mapping): mapping is Extract<typeof mapping, { kind: "omitted" }> => mapping.kind === "omitted")
    .map((mapping) => [mapping.transformationId, mapping]));
  const operations = transformations.map((record) => {
    if (mappings.get(record.id) === undefined) {
      throw new Error(`Canonical transformation ${record.id} has no omission mapping.`);
    }
    return {
      transformationId: record.id,
      operation: record.operation,
      cq: operationCategory(record.operation),
      reason: operationReason(record.operation),
      originalRanges: record.affectedRanges,
      retrievalHandles: [record.retrievalHandle],
      retainedRepresentatives: record.operation === "collapse-repetition"
        ? [record.affectedRanges[0]!]
        : [],
    };
  });
  const before = Buffer.byteLength(originalText, "utf8");
  const after = Buffer.byteLength(document.context.preparedText, "utf8");
  const outcome = after < before && document.tokenChange.delta < 0
    ? "reduced"
    : after > before || document.tokenChange.delta > 0
      ? "expanded"
      : "unchanged";
  const unsafeRepetitions = (analysis.projection?.repetition.candidates ?? [])
    .some((candidate) => !candidate.foldable);
  const reasons = outcome === "expanded"
    ? ["expanded", "unprofitable", ...(unsafeRepetitions ? ["unsafe"] : [])]
    : operations.length === 0
      ? ["no-change", "unprofitable", unsafeRepetitions ? "unsafe" : "inapplicable"]
      : [];
  return CompressionMetadataSchema.parse({
    schemaVersion: 1,
    policy: { id: "reversible", version: "v1" },
    sources: root.intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash })),
    task: root.task,
    tokenizer: {
      before: { ...document.tokenChange.before, tokenizer: root.tokenizer },
      after: { ...document.tokenChange.after, tokenizer: root.tokenizer },
    },
    tokenChange: document.tokenChange,
    bytes: { before, after },
    operations,
    protectedEvidenceIds: document.context.evidenceManifest.map(({ id }) => id),
    outcome,
    reasons,
  });
}

export async function prepareNoise(input: NoiseInput): Promise<NoiseResult> {
  const tokenizer = input.tokenizer ?? utf8EstimateTokenizer;
  const root = createPipelinePreparationRoot(input.intake, input.classification, undefined, tokenizer, input.scope);
  const expectedSources = root.intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash }));
  if (input.originalAnalysis.task.hash !== root.task.hash
    || input.originalAnalysis.task.presence !== root.task.presence
    || JSON.stringify(input.originalAnalysis.sources) !== JSON.stringify(expectedSources)) {
    throw new SourceError("Original analysis is not bound to the exact intake supplied to Noise.");
  }
  const plan = buildPlan(root, tokenizer);
  const preparation = await persistReductionPlan(plan, input.store, tokenizer);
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
    compression: createCompressionMetadata(plan.originalText, preparation.document, input.originalAnalysis, root),
  });
}

export const optimizeNoise = prepareNoise;

export async function optimizePipeline(
  input: OptimizationCompositionInput,
  options: OptimizationOptions = {},
): Promise<OptimizationResult> {
  const signal = options.signal;
  const stages = { ...defaultOptimizationStages, ...options.stages };
  OriginalAnalysisSchema.parse(input.originalAnalysis);
  validateClassificationEnvelope(input);
  throwIfCancelled(signal);

  const noise = NoiseResultSchema.parse(await stages.noise(input));
  throwIfCancelled(signal);

  const gap = validateGapResult(await stages.gap({
    originalAnalysis: input.originalAnalysis,
    noise,
    evidenceContract: input.evidenceContract,
    ...(input.classificationEnvelope === undefined ? {} : { classificationEnvelope: input.classificationEnvelope }),
  }));
  assertNoiseIdentity(noise, gap.noise, "Gap");
  throwIfCancelled(signal);

  const conflict = validateConflictResult(await stages.conflict({
    originalAnalysis: input.originalAnalysis,
    noise,
    ...(input.classificationEnvelope === undefined ? {} : { classificationEnvelope: input.classificationEnvelope }),
  }));
  assertNoiseIdentity(noise, conflict.noise, "Conflict");
  throwIfCancelled(signal);

  const legacyConflict = validateLegacyConflictResult(await stages.legacyConflict({
    originalAnalysis: input.originalAnalysis,
    noise,
    ...(input.classificationEnvelope === undefined ? {} : { classificationEnvelope: input.classificationEnvelope }),
  }));
  assertNoiseIdentity(noise, legacyConflict.noise, "Legacy conflict");
  throwIfCancelled(signal);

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
  canonicalEvaluations(result);
  return result;
}

export const optimize = optimizePipeline;
