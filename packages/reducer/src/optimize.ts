import {
  CompressionMetadataSchema,
  CqEvaluationSchema,
  NoiseResultSchema,
  hashText,
  type CqEvaluation,
  type NoiseResult,
  type OptimizationInput,
  type OptimizationResult,
  type OriginalAnalysis,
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

type Transformation = PreparedContext["context"]["transformations"][number];

function operationCategory(operation: Transformation["operation"]): "CQ-04" | "CQ-05" {
  return operation === "scope-omission" ? "CQ-05" : "CQ-04";
}

function operationReason(operation: Transformation["operation"]): string {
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

function makeEvaluation(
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

function rangesOverlap(left: { artifactId: string; range: { utf16: { start: number; end: number } } }, right: typeof left): boolean {
  return left.artifactId === right.artifactId
    && left.range.utf16.start < right.range.utf16.end
    && right.range.utf16.start < left.range.utf16.end;
}

function makeEvaluations(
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

function createCompressionMetadata(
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
