import { z } from "zod";
import {
  compareSufficiency, createSourceIndex, hashText, evaluateEvidenceGate, formatSufficiency, deriveDeveloperSignals, deriveMissingFacts,
  deriveModelFitFacts, deriveReductionFacts, deriveRepetitionCandidates, deriveRepetitionFacts, deriveSourceMatches,
  gateFor, SourceMatchesReportSchema, withExactContentMatches,
  EvidenceCoverageGateV2Schema, HashSchema, IdentifierSchema, PipelineClassificationEnvelopeSchema, PipelinePolicyIdentitySchema, ProjectionBindingSchema,
  ProtectionResultSchema, SufficiencyReportSchema,
} from "@context-overflow/core";
import type {
  ArtifactType, ContextWarning, EvidenceCoverage, EvidencePriority, EvidenceSpan,
  EvidenceCoverageGateV2, EvidenceGate, Readiness, RestorationChoice, SourceMapping, SourceRange, TokenChange, TransformationRecord, DeveloperSignalMatrix,
  BinaryWorkflowClassification, MissingFactsReport,
  PipelineAssessment, ProjectionBinding, ReductionFacts, RepetitionCandidates,
  RepetitionFacts, SourceMatchesReport,
} from "@context-overflow/core";
import { assessCompleteness, extractEvidence, parseDiagnosticFacts } from "@context-overflow/evidence";
import type { DiagnosticFacts } from "@context-overflow/evidence";
import type { CompletenessReport } from "@context-overflow/evidence";
import { canonicalEvaluations } from "@context-overflow/reducer";
import type { ReviewStore } from "@context-overflow/retrieval";
import { PageRequestSchema, ReviewError, ReviewRetrievalTargetSchema, TextRequestSchema } from "./contracts.js";
import type { PageRequest, ReviewBinding, ReviewRetrievalTarget, TextRequest, UserDecision } from "./contracts.js";
import { safeDisplay } from "./display.js";
import { assertCurrent, loadReview } from "./workflow.js";
import type { ValidatedReview } from "./workflow.js";
import type { ValidatedPreparation } from "@context-overflow/reducer";
import { classifyWorkflow } from "@context-overflow/classifiers";
import { PipelineFactsSummarySchema } from "./pipeline-facts-schema.js";
export { PipelineFactsSummarySchema } from "./pipeline-facts-schema.js";
import {
  EvidenceCoverageDeltaSchema,
  EvidenceCoverageReceiptSchema,
  evidenceCoverageMissing,
  evidenceCoverageStatement,
  projectEvidenceCoverage,
  type EvidenceCoverageDelta,
  type EvidenceCoverageReceipt,
  type EvidenceCoverageRecord,
} from "./evidence-coverage-v2/index.js";

export interface SourceSummary {
  id: string;
  name: string;
  type: ArtifactType;
  hash: string;
  handle: string;
  utf8Bytes: number;
  utf16Units: number;
  evidenceCount: number;
  omissionCount: number;
}

export type DiagnosticReceipt = Pick<DiagnosticFacts, "method" | "target" | "supported" | "complete" | "reportedFailureCount" | "parsedFailureCount" | "metadata">;
export type CompletenessReceipt = Pick<CompletenessReport, "method" | "status"> & {
  sources: Array<Pick<CompletenessReport["sources"][number], "sourceId" | "sourceHash" | "status" | "expectedFailureCount" | "capturedFailureCount" | "missingBlocks">>;
};
export type RepetitionReceipt = { method: "cq04-repetition-v1"; groupCount: number; foldableCount: number; nonFoldableCount: number };
export type WorkflowReceipt = Pick<ReturnType<typeof classifyWorkflow>, "label" | "confidence" | "ambiguous" | "reason">;

export type PipelineFactsSummary = z.infer<typeof PipelineFactsSummarySchema>;
export const PipelineProjectionSummarySchema = PipelineFactsSummarySchema;
export type PipelineProjectionSummary = PipelineFactsSummary;

export const PipelineCaseFileProjectionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  assessment: PipelineFactsSummarySchema.shape.assessment,
  projection: ProjectionBindingSchema,
  projectionIdentity: z.strictObject({
    digest: HashSchema,
    schemaVersion: z.literal(1),
    kind: z.enum(["automatic-conversation", "configured-handoff", "manual"]),
    policyVersion: z.string().min(1),
  }),
  classification: PipelineFactsSummarySchema.shape.classification,
  classificationEnvelope: PipelineClassificationEnvelopeSchema,
  policy: PipelinePolicyIdentitySchema,
  legacyScore: SufficiencyReportSchema,
  protection: ProtectionResultSchema.pick({ implementation: true, status: true }),
  verification: PipelineFactsSummarySchema.shape.verification,
  cq: PipelineFactsSummarySchema.shape.cq,
}).superRefine((pipeline, context) => {
  if (pipeline.projectionIdentity.digest !== pipeline.projection.textHash
    || pipeline.projectionIdentity.kind !== pipeline.projection.kind
    || pipeline.projectionIdentity.policyVersion !== pipeline.projection.policyVersion) {
    context.addIssue({
      code: "custom",
      path: ["projectionIdentity"],
      message: "The case-file projection identity must bind to the exact displayed projection.",
    });
  }
  const binary = pipeline.classificationEnvelope.binary;
  if (pipeline.classification.label !== binary.label
    || pipeline.classification.classifierVersion !== binary.classifierVersion
    || pipeline.classification.confidence !== binary.confidence
    || pipeline.classification.decisionType !== binary.decisionType
    || pipeline.classification.ciScore !== binary.ciScore
    || pipeline.classification.bugFixScore !== binary.bugFixScore
    || JSON.stringify(pipeline.classification.matchedFeatures)
      !== JSON.stringify(binary.matchedFeatures.map(({ id, contribution }) => ({ id, contribution })))
    || pipeline.classification.ambiguous !== binary.ambiguous
    || pipeline.classification.reason !== binary.reason
    || pipeline.classification.routing !== pipeline.classificationEnvelope.routing.kind) {
    context.addIssue({
      code: "custom",
      path: ["classification"],
      message: "The compact classification projection must match the bound classification envelope.",
    });
  }
});
export type PipelineCaseFileProjection = z.infer<typeof PipelineCaseFileProjectionSchema>;

export const PipelineReceiptProjectionSchema = z.strictObject({
  schemaVersion: z.literal(2),
  assessment: z.strictObject({ handle: z.string(), digest: HashSchema, schemaVersion: z.literal(1) }),
  projection: z.strictObject({
    digest: HashSchema, schemaVersion: z.literal(1),
    kind: z.enum(["automatic-conversation", "configured-handoff", "manual"]),
    policyVersion: z.string().min(1),
  }),
  classification: z.strictObject({
    label: z.enum(["ci_failure", "bug_fix"]),
    routing: z.enum(["ci-failure", "bug-fix"]),
    classifierVersion: z.literal("binary-workflow-rules-v2"),
    confidence: z.number().min(0).max(1),
    decisionType: z.enum(["explicit-rule", "score", "fallback"]),
    ciScore: z.number().int().min(0).max(1000),
    bugFixScore: z.number().int().min(0).max(1000),
    matchedFeatures: z.array(z.strictObject({
      id: IdentifierSchema,
      contribution: z.number().int().min(-100).max(100),
    })).max(64),
    ambiguous: z.boolean(),
    reason: z.string().min(1),
  }),
  policy: z.strictObject({
    classifierVersion: z.string(),
    analysisVersion: z.string(),
    reductionPolicyVersion: z.string(),
  }),
  evidenceCoverage: EvidenceCoverageReceiptSchema,
  gate: EvidenceCoverageGateV2Schema,
  delivery: z.strictObject({
    digest: HashSchema,
    status: z.enum(["sendable", "blocked"]),
    textHash: HashSchema.nullable(),
  }),
  verification: z.strictObject({
    source: z.literal("verification-placeholder-v1"),
    implementation: z.literal("passthrough-v1"),
    status: z.literal("not-implemented"),
    decision: z.literal("not-evaluated"),
    verificationScore: z.null(),
  }),
  cq: z.strictObject({
    evaluations: z.array(z.strictObject({
      detectorId: z.string(), category: z.string(), outcome: z.string(),
    })).length(8),
    findingCount: z.number().int().nonnegative(),
    compression: z.strictObject({
      schemaVersion: z.literal(1),
      bytes: z.strictObject({ before: z.number().int().nonnegative(), after: z.number().int().nonnegative() }),
      outcome: z.enum(["reduced", "unchanged", "expanded"]),
      operationCount: z.number().int().nonnegative(),
      protectedEvidenceCount: z.number().int().nonnegative(),
    }),
  }),
});
export type PipelineReceiptProjection = z.infer<typeof PipelineReceiptProjectionSchema>;

export interface PipelineClassificationReceipt {
  label: BinaryWorkflowClassification["label"];
  routing: "ci-failure" | "bug-fix";
  classifierVersion: "binary-workflow-rules-v2";
  confidence: number;
  decisionType: BinaryWorkflowClassification["decisionType"];
  ciScore: number;
  bugFixScore: number;
  matchedFeatures: Array<Pick<BinaryWorkflowClassification["matchedFeatures"][number], "id" | "contribution">>;
  ambiguous: boolean;
  reason: string;
}

export interface PipelineReceiptSummary extends Omit<PipelineFactsSummary, "projection" | "classification"> {
  projection: ProjectionBinding;
  classification: PipelineClassificationReceipt;
}

interface ReceiptSummaryCommon {
  kind: "local-context-receipt";
  binding: ReviewBinding;
  status: "pending" | "approved" | "rejected";
  decision: UserDecision | null;
  packageId: string;
  summary: string;
  readiness: Readiness;
  tokenChange: TokenChange;
  original: { utf8Bytes: number; utf16Units: number };
  prepared: { utf8Bytes: number; utf16Units: number };
  counts: { sources: number; evidence: number; visibleEvidence: number; storedEvidence: number; transformations: number; warnings: number; mappings: number; retrieval: number; restorations: number };
  warningCounts: Partial<Record<ContextWarning["code"], number>>;
  signals: DeveloperSignalMatrix;
  workflow: WorkflowReceipt;
  diagnostics: DiagnosticReceipt;
  completeness: CompletenessReceipt;
  repetition: RepetitionReceipt;
  sources: SourceSummary[];
}

export interface LegacyReceiptSummary extends ReceiptSummaryCommon {
  schemaVersion: 1;
  gate: EvidenceGate;
  evidenceCoverage?: undefined;
  pipeline?: undefined;
}

export interface PipelineReceiptSummaryV2 extends ReceiptSummaryCommon {
  schemaVersion: 2;
  gate: EvidenceCoverageGateV2;
  evidenceCoverage: EvidenceCoverageReceipt;
  pipeline: PipelineReceiptSummary;
}

export type ReceiptSummary = LegacyReceiptSummary | PipelineReceiptSummaryV2;

export function compareReceiptEvidenceCoverage(
  before: ReceiptSummary,
  after: ReceiptSummary,
): EvidenceCoverageDelta {
  if (before.schemaVersion === 1 && after.schemaVersion === 1) {
    return EvidenceCoverageDeltaSchema.parse(
      compareSufficiency(before.gate.sufficiency, after.gate.sufficiency),
    );
  }
  if (before.schemaVersion !== 2 || after.schemaVersion !== 2
    || before.evidenceCoverage.coverage === null
    || after.evidenceCoverage.coverage === null) {
    throw new ReviewError(
      "invalid-review",
      "Historical and current evidence scores cannot be compared without a valid current pipeline review.",
    );
  }
  const rank = {
    "not-applicable": 0,
    absent: 1,
    conflicting: 1,
    partial: 2,
    satisfied: 3,
  } as const;
  const previous = new Map(
    before.evidenceCoverage.parameters.map(({ id, status }) => [id, status]),
  );
  const delta = after.evidenceCoverage.coverage - before.evidenceCoverage.coverage;
  return EvidenceCoverageDeltaSchema.parse({
    before: before.evidenceCoverage.coverage,
    after: after.evidenceCoverage.coverage,
    delta: Math.round((delta + Number.EPSILON) * 100) / 100,
    resolved: after.evidenceCoverage.parameters
      .filter(({ id, status }) => rank[status] > rank[previous.get(id) ?? "absent"])
      .map(({ id }) => id),
    regressed: after.evidenceCoverage.parameters
      .filter(({ id, status }) => rank[status] < rank[previous.get(id) ?? "absent"])
      .map(({ id }) => id),
    suppliedReferences: [],
  });
}

export interface FactsSummary {
  kind: "context-overflow-facts";
  signals: DeveloperSignalMatrix;
  sourceMatches: SourceMatchesReport;
  repetitionCandidates: RepetitionCandidates;
  missingFacts: MissingFactsReport;
  reduction: ReductionFacts;
  modelFit: ReturnType<typeof deriveModelFitFacts>;
  pipeline?: PipelineFactsSummary;
}

export interface PipelinePreparationSummary {
  gate: EvidenceCoverageGateV2;
  evidenceCoverage: EvidenceCoverageReceipt;
  signals: DeveloperSignalMatrix;
  diagnostics: DiagnosticReceipt;
  completeness: CompletenessReceipt;
  repetition: RepetitionFacts;
  pipeline: PipelineFactsSummary;
}

export function pipelineDiagnostics(assessment: PipelineAssessment): DiagnosticReceipt {
  const projection = assessment.body.originalAnalysis.projection;
  if (projection === undefined) {
    throw new ReviewError("invalid-review", "The persisted pipeline assessment has no original-source projection.");
  }
  const sources = projection.diagnostics.sources;
  const targets = [...new Set(sources.map((source) => source.target))];
  const units = [...new Set(sources
    .filter((source) => source.reportedFailureCount.known)
    .map((source) => source.reportedFailureCount.unit))];
  const supported = sources.length > 0 && sources.every((source) => source.supported);
  const known = supported && units.length === 1;
  return {
    method: "diagnostic-facts-v1",
    target: targets.length === 1 ? targets[0]! : targets.length === 0 ? "unsupported" : "generic",
    supported,
    complete: sources.length > 0 && sources.every((source) => source.complete),
    reportedFailureCount: {
      known,
      value: known
        ? sources.reduce((total, source) => total + (source.reportedFailureCount.value ?? 0), 0)
        : null,
      unit: units.length === 1 ? units[0]! : "unknown",
    },
    parsedFailureCount: sources.reduce((total, source) => total + source.parsedFailureCount, 0),
    metadata: {
      command: sources.find((source) => source.command !== null)?.command ?? null,
      exitCode: sources.find((source) => source.exitCode !== null)?.exitCode ?? null,
    },
  };
}

export function pipelineSourceMatches(assessment: PipelineAssessment): SourceMatchesReport {
  const projection = assessment.body.originalAnalysis.projection;
  if (projection === undefined) {
    throw new ReviewError("invalid-review", "The persisted pipeline assessment has no source-match projection.");
  }
  return SourceMatchesReportSchema.parse({
    method: "cq01-source-matches-v1",
    status: projection.sourceMatches.status,
    matches: projection.sourceMatches.matches.map(({ evidenceId, sourceIds, reference }) => ({
      evidenceId, sourceIds, reference,
    })),
    unmatchedEvidenceIds: projection.sourceMatches.unmatchedEvidenceIds,
    exactContentMatches: projection.sourceMatches.exactContentMatches.map(({ sourceId, sourceHash, contentLength }) => ({
      sourceId, sourceHash, contentLength,
    })),
    coverage: projection.sourceMatches.coverage,
    exactContentCoverage: projection.sourceMatches.exactContentCoverage,
    filesystemLookup: false,
    fuzzyMatching: false,
  });
}

export function pipelineRepetitionFacts(assessment: PipelineAssessment): RepetitionFacts {
  const projection = assessment.body.originalAnalysis.projection;
  if (projection === undefined) {
    throw new ReviewError("invalid-review", "The persisted pipeline assessment has no repetition projection.");
  }
  return {
    method: "cq04-repetition-v1",
    groups: projection.repetition.candidates.map((candidate, index) => ({
      id: `pipeline-repetition-${candidate.sourceId}-${index}`,
      sourceId: candidate.sourceId,
      occurrenceCount: candidate.occurrenceCount,
      representativeRange: candidate.representativeRange,
      omittedRange: candidate.repeatedRange,
      distinguishingEvidenceIds: [],
      mandatoryEvidenceIds: [],
      foldable: candidate.foldable,
      foldReason: candidate.reason,
    })),
  };
}

export function pipelineMissingFacts(assessment: PipelineAssessment): MissingFactsReport {
  const projection = assessment.body.originalAnalysis.projection;
  if (projection === undefined) {
    throw new ReviewError("invalid-review", "The persisted pipeline assessment has no missing-facts projection.");
  }
  return projection.missingFacts.status === "available"
    ? projection.missingFacts.report
    : deriveMissingFacts(assessment.body.legacyScore);
}

export function pipelineReductionFacts(assessment: PipelineAssessment, originalBytes?: number): ReductionFacts {
  const optimization = assessment.body.optimization;
  const projection = assessment.body.originalAnalysis.projection;
  if (projection === undefined) {
    throw new ReviewError("invalid-review", "The persisted pipeline assessment has no reduction projection.");
  }
  return deriveReductionFacts(
    originalBytes ?? optimization.noise.compression.bytes.before,
    optimization.noise.preparedContext.context.preparedText,
    optimization.noise.preparedContext.tokenChange,
    optimization.noise.preparedContext.context.transformations,
    null,
    {
      scopeKind: projection.scopes.some((scope) => scope.kind === "explicit-source-range")
        ? "explicit-source-range"
        : "whole-intake",
      mandatoryEvidencePreserved: optimization.noise.compression.protectedEvidenceIds.length > 0,
    },
  );
}

function pipelineFreshnessStatus(assessment: PipelineAssessment): "match" | "mismatch" | "unknown" {
  const comparisons = assessment.body.originalAnalysis.authorizedSourceComparisons ?? [];
  if (comparisons.length === 0) return "unknown";
  if (comparisons.some(({ status }) => status === "mismatch")) return "mismatch";
  if (comparisons.every(({ status }) => status === "equal")) return "match";
  return "unknown";
}

function pipelineClassification(assessment: PipelineAssessment): BinaryWorkflowClassification {
  const classification = assessment.body.classificationEnvelope?.binary;
  if (classification === undefined) {
    throw new ReviewError("invalid-review", "The persisted pipeline assessment has no binary classification.");
  }
  return classification;
}

function pipelineProjectionSummary(
  assessment: PipelineAssessment,
  assessmentHandle: string,
  evidenceCoverage: EvidenceCoverageRecord,
): PipelineReceiptSummary {
  const projection = assessment.body.originalAnalysis.projection;
  if (projection === undefined) {
    throw new ReviewError("invalid-review", "The persisted pipeline assessment has no original-source projection.");
  }
  const classification = pipelineClassification(assessment);
  const evaluations = canonicalEvaluations(assessment.body.optimization);
  return {
    assessment: {
      handle: assessmentHandle,
      digest: assessment.digest,
      schemaVersion: 1,
    },
    projection: assessment.body.projection,
    classification: {
      label: classification.label,
      routing: assessment.body.classificationEnvelope!.routing.kind,
      classifierVersion: classification.classifierVersion,
      confidence: classification.confidence,
      decisionType: classification.decisionType,
      ciScore: classification.ciScore,
      bugFixScore: classification.bugFixScore,
      matchedFeatures: classification.matchedFeatures.map(({ id, contribution }) => ({ id, contribution })),
      ambiguous: classification.ambiguous,
      reason: classification.reason,
    },
    policy: assessment.body.policy,
    evidenceCoverage: projectEvidenceCoverage(evidenceCoverage.body.result),
    gate: evidenceCoverage.body.gate,
    delivery: {
      digest: evidenceCoverage.body.deliveryDigest,
      status: evidenceCoverage.body.deliveryProjection.status,
      textHash: evidenceCoverage.body.deliveryProjection.textHash,
    },
    verification: {
      source: "verification-placeholder-v1",
      implementation: assessment.body.verification.implementation,
      status: assessment.body.verification.status,
      decision: assessment.body.verification.decision,
      verificationScore: assessment.body.verification.verificationScore,
    },
    cq: {
      evaluations: [...evaluations],
      findings: [...assessment.body.optimization.gapFindings, ...assessment.body.optimization.conflictFindings],
      compression: assessment.body.optimization.noise.compression,
      sourceMatches: pipelineSourceMatches(assessment),
      repetitionCandidates: projection.repetition,
      missingFacts: pipelineMissingFacts(assessment),
    },
  };
}

export function projectPipelineCaseFile(
  assessment: PipelineAssessment,
  assessmentHandle: string,
  evidenceCoverage: EvidenceCoverageRecord,
): PipelineCaseFileProjection {
  const summary = pipelineProjectionSummary(assessment, assessmentHandle, evidenceCoverage);
  const classificationEnvelope = assessment.body.classificationEnvelope;
  if (classificationEnvelope === undefined) {
    throw new ReviewError("invalid-review", "The persisted pipeline assessment has no binary classification envelope.");
  }
  return PipelineCaseFileProjectionSchema.parse({
    schemaVersion: 1,
    assessment: summary.assessment,
    projection: summary.projection,
    projectionIdentity: {
      digest: summary.projection.textHash,
      schemaVersion: 1,
      kind: summary.projection.kind,
      policyVersion: summary.projection.policyVersion,
    },
    classification: summary.classification,
    classificationEnvelope,
    policy: summary.policy,
    legacyScore: assessment.body.legacyScore,
    protection: {
      implementation: assessment.body.protection.implementation,
      status: assessment.body.protection.status,
    },
    verification: summary.verification,
    cq: summary.cq,
  });
}

export function projectPipelineSummary(summary: PipelineReceiptSummary): PipelineReceiptProjection {
  return PipelineReceiptProjectionSchema.parse({
    schemaVersion: 2,
    assessment: summary.assessment,
    classification: summary.classification,
    policy: {
      classifierVersion: summary.policy.classifierVersion,
      analysisVersion: summary.policy.analysisVersion,
      reductionPolicyVersion: summary.policy.reductionPolicy.version,
    },
    evidenceCoverage: summary.evidenceCoverage,
    gate: summary.gate,
    delivery: summary.delivery,
    verification: summary.verification,
    projection: {
      digest: summary.projection.textHash,
      schemaVersion: 1,
      kind: summary.projection.kind,
      policyVersion: summary.projection.policyVersion,
    },
    cq: {
      evaluations: summary.cq.evaluations.map(({ detectorId, category, outcome }) => ({
        detectorId, category, outcome,
      })),
      findingCount: summary.cq.findings.length,
      compression: {
        schemaVersion: summary.cq.compression.schemaVersion,
        bytes: summary.cq.compression.bytes,
        outcome: summary.cq.compression.outcome,
        operationCount: summary.cq.compression.operations.length,
        protectedEvidenceCount: summary.cq.compression.protectedEvidenceIds.length,
      },
    },
  });
}

function projectPipelineFactsSummary(summary: PipelineReceiptSummary): PipelineFactsSummary {
  return PipelineFactsSummarySchema.parse({
    ...summary,
    projection: {
      digest: summary.projection.textHash,
      schemaVersion: 1,
      kind: summary.projection.kind,
      policyVersion: summary.projection.policyVersion,
    },
  });
}

export function createPipelineReceiptSummary(review: ValidatedReview): ReceiptSummary {
  const pipelineBinding = "pipeline" in review.binding ? review.binding : null;
  if (review.pipeline === undefined || pipelineBinding === null || review.evidenceCoverage === undefined) {
    throw new ReviewError(
      "invalid-review",
      "This pipeline review has no current Evidence Coverage sidecar. Re-prepare through the current pipeline.",
    );
  }
  return createReceiptSummaryInternal(review, review.pipeline);
}

function createReceiptSummaryInternal(review: ValidatedReview, assessment?: PipelineAssessment): ReceiptSummary {
  const { document, root } = review.preparation;
  if (review.state.status === "invalidated") {
    throw new ReviewError("stale-review", "Reopen the invalidated review before inspection.");
  }
  const warningCounts: ReceiptSummary["warningCounts"] = {};
  for (const warning of document.context.warnings) {
    warningCounts[warning.code] = (warningCounts[warning.code] ?? 0) + 1;
  }
  const visibleEvidence = document.evidenceCoverage.filter((entry) => entry.outputRange !== null).length;
  const evidenceCounts = new Map<string, number>();
  for (const span of document.context.evidenceManifest) {
    evidenceCounts.set(span.artifactId, (evidenceCounts.get(span.artifactId) ?? 0) + 1);
  }
  const omissionCounts = new Map<string, number>();
  for (const mapping of document.mappings) {
    if (mapping.kind === "omitted") {
      omissionCounts.set(mapping.source.artifactId, (omissionCounts.get(mapping.source.artifactId) ?? 0) + 1);
    }
  }
  const workflow = assessment === undefined
    ? classifyWorkflow({
        request: root.intake.request,
        ...(root.intake.intent.status === "explicit" && root.intake.intent.intent !== null
          ? { explicitIntent: root.intake.intent.intent }
          : {}),
        sources: root.intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name, content: artifact.content, hash: artifact.hash })),
      })
    : pipelineClassification(assessment);
  const legacyGate = assessment === undefined
    ? evaluateEvidenceGate({
        integrity: review.preparation.integrity, readiness: document.context.readiness,
        sourceTypes: root.intake.sources.map(({ artifact }) => artifact.type),
        sources: root.intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name, content: artifact.content })),
        evidence: document.context.evidenceManifest,
        estimatedContextTokens: document.tokenChange.after.count, intent: root.intake.intent.intent,
        intentStatus: root.intake.intent.status,
        workflow,
      })
    : gateFor(assessment.body.legacyScore, {
        integrity: review.preparation.integrity,
        readiness: document.context.readiness,
        sourceTypes: root.intake.sources.map(({ artifact }) => artifact.type),
        evidence: document.context.evidenceManifest,
        estimatedContextTokens: document.tokenChange.after.count,
        intent: root.intake.intent.intent,
      });
  const evidenceCoverage = assessment === undefined ? undefined : review.evidenceCoverage;
  if (assessment !== undefined && evidenceCoverage === undefined) {
    throw new ReviewError(
      "invalid-review",
      "This pipeline review has no current Evidence Coverage sidecar. Re-prepare through the current pipeline.",
    );
  }
  const diagnostics = assessment === undefined
    ? (() => {
        const diagnosticFacts = parseDiagnosticFacts(extractEvidence(root.intake));
        return {
          method: diagnosticFacts.method, target: diagnosticFacts.target, supported: diagnosticFacts.supported,
          complete: diagnosticFacts.complete,
          reportedFailureCount: diagnosticFacts.reportedFailureCount, parsedFailureCount: diagnosticFacts.parsedFailureCount,
          metadata: diagnosticFacts.metadata,
        } satisfies DiagnosticReceipt;
      })()
    : pipelineDiagnostics(assessment);
  const completeness = assessment === undefined
    ? (() => {
        const completenessReport = assessCompleteness(extractEvidence(root.intake));
        return {
          method: completenessReport.method, status: completenessReport.status,
          sources: completenessReport.sources.map((source) => ({ ...source })),
        } satisfies CompletenessReceipt;
      })()
    : {
        method: "cq03-completeness-v1" as const,
        status: assessment.body.originalAnalysis.projection?.completeness.status ?? "unknown",
        sources: (assessment.body.originalAnalysis.projection?.completeness.sources ?? []).map((source) => ({
          sourceId: source.sourceId,
          sourceHash: source.sourceHash,
          status: source.status,
          expectedFailureCount: source.expectedFailureCount,
          capturedFailureCount: source.capturedFailureCount,
          missingBlocks: source.missingBlocks,
        })),
      };
  const repetitionFacts = assessment === undefined
    ? deriveRepetitionFacts(document.context.transformations, document.context.evidenceManifest)
    : pipelineRepetitionFacts(assessment);
  const repetition: RepetitionReceipt = {
    method: repetitionFacts.method, groupCount: repetitionFacts.groups.length,
    foldableCount: repetitionFacts.groups.filter((group) => group.foldable).length,
    nonFoldableCount: repetitionFacts.groups.filter((group) => !group.foldable).length,
  };
  const signals = assessment === undefined
    ? deriveDeveloperSignals({
        sufficiency: legacyGate.sufficiency, evidence: document.context.evidenceManifest,
        warnings: document.context.warnings, transformations: document.context.transformations,
        readiness: document.context.readiness, sourceCount: root.intake.sources.length, hasCurrentBinding: true,
      })
    : deriveDeveloperSignals({
        sufficiency: assessment.body.legacyScore,
        evidence: document.context.evidenceManifest,
        warnings: document.context.warnings,
        transformations: document.context.transformations,
        readiness: document.context.readiness,
        sourceCount: root.intake.sources.length,
        sourceMatches: pipelineSourceMatches(assessment),
        repetitionFacts,
        missingFactsReport: pipelineMissingFacts(assessment),
        freshnessStatus: pipelineFreshnessStatus(assessment),
        hasCurrentBinding: true,
      });
  const pipeline = assessment === undefined
    ? undefined
    : pipelineProjectionSummary(
        assessment,
        "pipeline" in review.binding ? review.binding.pipeline.assessment.handle : assessment.digest,
        evidenceCoverage!,
      );
  const common = {
    kind: "local-context-receipt" as const,
    binding: review.binding,
    status: review.state.status, decision: review.state.decision,
    packageId: document.context.id,
    summary: "Validated context; source bytes retrievable.",
    readiness: document.context.readiness, tokenChange: document.tokenChange,
    original: {
      utf8Bytes: root.intake.sources.reduce((sum, source) => sum + source.artifact.byteLength, 0),
      utf16Units: root.intake.sources.reduce((sum, source) => sum + source.artifact.content.length, 0),
    },
    prepared: { utf8Bytes: Buffer.byteLength(document.context.preparedText), utf16Units: document.context.preparedText.length },
    counts: {
      sources: root.intake.sources.length, evidence: document.context.evidenceManifest.length, visibleEvidence,
      storedEvidence: document.evidenceCoverage.length - visibleEvidence,
      transformations: document.context.transformations.length, warnings: document.context.warnings.length,
      mappings: document.mappings.length, retrieval: document.context.retrievalIndex.length,
      restorations: root.schemaVersion === 2
        || ((root.schemaVersion === 3 || root.schemaVersion === 4) && root.restorations !== undefined)
        ? (root.restorations ?? []).length : 0,
    },
    warningCounts,
    workflow: {
      label: workflow.label,
      confidence: workflow.confidence,
      ambiguous: workflow.ambiguous,
      reason: workflow.reason,
    },
    signals,
    diagnostics,
    completeness,
    repetition,
    sources: root.intake.sources.map(({ artifact }) => ({
      id: artifact.id, name: artifact.name, type: artifact.type, hash: artifact.hash, handle: `blob:${artifact.hash}`,
      utf8Bytes: artifact.byteLength, utf16Units: artifact.content.length,
      evidenceCount: evidenceCounts.get(artifact.id) ?? 0, omissionCount: omissionCounts.get(artifact.id) ?? 0,
    })),
  };
  return assessment === undefined ? {
    ...common,
    schemaVersion: 1,
    gate: legacyGate,
  } : {
    ...common,
    schemaVersion: 2,
    gate: evidenceCoverage!.body.gate,
    evidenceCoverage: projectEvidenceCoverage(evidenceCoverage!.body.result),
    pipeline: pipeline!,
  };
}

export function createReceiptSummary(review: ValidatedReview): ReceiptSummary {
  return review.pipeline === undefined
    ? createReceiptSummaryInternal(review)
    : createPipelineReceiptSummary(review);
}

export function createFactsSummary(review: ValidatedReview): FactsSummary {
  const receipt = createReceiptSummary(review);
  const { document, root } = review.preparation;
  if (review.pipeline !== undefined && receipt.schemaVersion === 2) {
    const pipeline = projectPipelineFactsSummary(receipt.pipeline);
    return {
      kind: "context-overflow-facts",
      signals: receipt.signals,
      sourceMatches: pipeline.cq.sourceMatches,
      repetitionCandidates: pipeline.cq.repetitionCandidates,
      missingFacts: pipeline.cq.missingFacts,
      reduction: pipelineReductionFacts(
        review.pipeline,
        root.intake.sources.reduce((bytes, { artifact }) => bytes + artifact.byteLength, 0),
      ),
      modelFit: deriveModelFitFacts(root.intake.request ?? ""),
      pipeline,
    };
  }
  if (receipt.schemaVersion !== 1) {
    throw new ReviewError("invalid-review", "Pipeline facts require a current Evidence Coverage receipt.");
  }

  const sources = root.intake.sources.map(({ artifact }) => ({
    id: artifact.id, name: artifact.name, content: artifact.content,
  }));
  const evidence = document.context.evidenceManifest;
  const repetitionCandidates = deriveRepetitionCandidates(sources, evidence);
  const missingFacts = deriveMissingFacts(receipt.gate.sufficiency);
  const sourceMatches = withExactContentMatches(
    deriveSourceMatches(evidence, sources),
    root.intake.sources
      .filter(({ artifact }) => ["stdin", "pasted-text", "local-review-upload"].includes(String(artifact.metadata.origin)))
      .map(({ artifact }) => artifact.content),
    root.intake.sources
      .filter(({ artifact }) => artifact.metadata.origin === "local-file")
      .map(({ artifact }) => ({ id: artifact.id, content: artifact.content })),
  );
  const repetitionFacts = deriveRepetitionFacts(document.context.transformations, evidence);
  const signals = deriveDeveloperSignals({
    sufficiency: receipt.gate.sufficiency,
    evidence,
    warnings: document.context.warnings,
    transformations: document.context.transformations,
    readiness: document.context.readiness,
    sourceCount: sources.length,
    sourceMatches,
    repetitionFacts,
    missingFactsReport: missingFacts,
    hasCurrentBinding: true,
  });
  return {
    kind: "context-overflow-facts",
    signals,
    sourceMatches,
    repetitionCandidates,
    missingFacts,
    reduction: deriveReductionFacts(
      root.intake.sources.reduce((bytes, { artifact }) => bytes + artifact.byteLength, 0),
      document.context.preparedText,
      document.tokenChange,
      document.context.transformations,
      null,
      {
        scopeKind: (root.schemaVersion === 3 || root.schemaVersion === 4) && root.scope !== undefined
          ? root.scope.kind
          : "whole-intake",
        mandatoryEvidencePreserved: true,
      },
    ),
    modelFit: deriveModelFitFacts(root.intake.request ?? ""),
  };
}

export function createPipelinePreparationSummary(
  assessment: PipelineAssessment,
  preparation: ValidatedPreparation,
  evidenceCoverage: EvidenceCoverageRecord,
  assessmentHandle = assessment.digest,
): PipelinePreparationSummary {
  const { document, root } = preparation;
  const projection = assessment.body.originalAnalysis.projection;
  if (projection === undefined) {
    throw new ReviewError("invalid-review", "The persisted pipeline assessment has no original-source projection.");
  }
  const repetition = pipelineRepetitionFacts(assessment);
  const pipeline = projectPipelineFactsSummary(
    pipelineProjectionSummary(assessment, assessmentHandle, evidenceCoverage),
  );
  const signals = deriveDeveloperSignals({
    sufficiency: assessment.body.legacyScore,
    evidence: document.context.evidenceManifest,
    warnings: document.context.warnings,
    transformations: document.context.transformations,
    readiness: document.context.readiness,
    sourceCount: root.intake.sources.length,
    sourceMatches: pipeline.cq.sourceMatches,
    repetitionFacts: repetition,
    missingFactsReport: pipeline.cq.missingFacts,
    freshnessStatus: pipelineFreshnessStatus(assessment),
  });
  return {
    gate: evidenceCoverage.body.gate,
    evidenceCoverage: projectEvidenceCoverage(evidenceCoverage.body.result),
    signals,
    diagnostics: pipelineDiagnostics(assessment),
    completeness: {
      method: "cq03-completeness-v1",
      status: projection.completeness.status,
      sources: projection.completeness.sources.map((source) => ({
        sourceId: source.sourceId,
        sourceHash: source.sourceHash,
        status: source.status,
        expectedFailureCount: source.expectedFailureCount,
        capturedFailureCount: source.capturedFailureCount,
        missingBlocks: source.missingBlocks,
      })),
    },
    repetition,
    pipeline,
  };
}

export type EvidenceRow = Omit<EvidenceSpan, "content"> & { contentUtf16Length: number; coverage: EvidenceCoverage; ranking: EvidencePriority };
export interface RetrievalRow { handle: string; hash: string; byteLength: number; sourceOccurrences: number; evidenceOccurrences: number }
export type LedgerRow = EvidenceRow | TransformationRecord | ContextWarning | SourceMapping | RetrievalRow | RestorationChoice;
export interface ReceiptPage {
  binding: ReviewBinding;
  section: PageRequest["section"];
  offset: number;
  total: number;
  nextOffset: number | null;
  items: LedgerRow[];
}

export async function inspectReceipt(store: ReviewStore, expectedAnchor: string): Promise<ReceiptSummary> {
  return createReceiptSummary(await loadReview(store, expectedAnchor));
}

export async function receiptPage(store: ReviewStore, expectedAnchor: string, binding: ReviewBinding, input: PageRequest): Promise<ReceiptPage> {
  const request = PageRequestSchema.parse(input);
  const review = await loadReview(store, expectedAnchor, binding);
  const { document, root } = review.preparation;
  if (request.sourceId !== undefined && !root.intake.sources.some(({ artifact }) => artifact.id === request.sourceId)) {
    throw new ReviewError("invalid-request", "That source does not belong to the selected case.");
  }
  let rows: LedgerRow[];
  if (request.section === "evidence") {
    const ranking = extractEvidence(root.intake).ranking;
    rows = document.context.evidenceManifest
      .map((span, index) => ({ span, index }))
      .filter(({ span }) => request.sourceId === undefined || span.artifactId === request.sourceId)
      .slice(request.offset, request.offset + request.limit)
      .map(({ span, index }) => {
        const coverage = document.evidenceCoverage[index];
        const priority = ranking[index];
        if (coverage === undefined || priority === undefined) {
          throw new ReviewError("invalid-review", "A canonical occurrence is missing its coverage or ranking.");
        }
        const { content, ...metadata } = span;
        return { ...metadata, contentUtf16Length: content.length, coverage, ranking: priority };
      });
    const total = document.context.evidenceManifest.filter((span) => request.sourceId === undefined || span.artifactId === request.sourceId).length;
    await assertCurrent(store, review);
    return paged(review.binding, request, rows, total);
  }
  if (request.section === "transformations") {
    rows = document.context.transformations.filter((record) => request.sourceId === undefined || record.affectedRanges.some((source) => source.artifactId === request.sourceId));
  } else if (request.section === "warnings") {
    rows = document.context.warnings.filter((warning) => request.sourceId === undefined || warning.sources.some((source) => source.artifactId === request.sourceId));
  } else if (request.section === "mappings") {
    rows = document.mappings.filter((mapping) => request.sourceId === undefined || mapping.source.artifactId === request.sourceId);
  } else if (request.section === "restorations") {
    rows = root.schemaVersion === 2 ? root.restorations.filter((choice) => request.sourceId === undefined || choice.source.artifactId === request.sourceId) : [];
  } else {
    rows = document.context.retrievalIndex
      .filter((entry) => request.sourceId === undefined || entry.sources.some((source) => source.artifactId === request.sourceId))
      .map((entry) => ({
        handle: entry.handle, hash: entry.hash, byteLength: entry.byteLength,
        sourceOccurrences: entry.sources.length, evidenceOccurrences: entry.evidenceIds.length,
      }));
  }
  await assertCurrent(store, review);
  return paged(review.binding, request, rows.slice(request.offset, request.offset + request.limit), rows.length);
}

function paged(binding: ReviewBinding, request: PageRequest, items: LedgerRow[], total: number): ReceiptPage {
  if (request.offset > total) {
    throw new ReviewError("invalid-request", "The requested page is beyond this ledger. Return to its first page.");
  }
  return {
    binding, section: request.section, offset: request.offset, total,
    nextOffset: request.offset + items.length < total ? request.offset + items.length : null, items,
  };
}

export interface TextPage {
  binding: ReviewBinding;
  view: TextRequest["view"];
  text: string;
  range: SourceRange;
  totalUtf16: number;
  totalUtf8: number;
  hash: string;
  nextOffset: number | null;
}

export async function reviewText(store: ReviewStore, expectedAnchor: string, binding: ReviewBinding, input: TextRequest): Promise<TextPage> {
  const request = TextRequestSchema.parse(input);
  const review = await loadReview(store, expectedAnchor, binding);
  const { document, root } = review.preparation;
  let text: string;
  if (request.view === "original" || request.view === "prepared") {
    if (request.transformationId !== undefined || request.evidenceId !== undefined) {
      throw new ReviewError("invalid-request", "Source/payload views do not accept an omission or occurrence selector.");
    }
    if (request.sourceId === undefined) {
      if (request.view !== "prepared") {
        throw new ReviewError("invalid-request", "Select an original source by its explicit source ID.");
      }
      text = document.context.preparedText;
    } else {
      const source = root.intake.sources.find(({ artifact }) => artifact.id === request.sourceId);
      if (source === undefined) {
        throw new ReviewError("invalid-request", "That source does not belong to the selected case.");
      }
      text = request.view === "original" ? source.artifact.content
        : document.mappings.filter((mapping) => mapping.source.artifactId === request.sourceId)
          .map((mapping) => document.context.preparedText.slice(mapping.outputRange.utf16.start, mapping.outputRange.utf16.end)).join("");
    }
  } else if (request.view === "omission") {
    if (request.sourceId !== undefined || request.evidenceId !== undefined || request.transformationId === undefined) {
      throw new ReviewError("invalid-request", "An omission view requires only its exact transformation ID.");
    }
    const omission = document.mappings.find((mapping) => mapping.kind === "omitted" && mapping.transformationId === request.transformationId);
    const source = root.intake.sources.find(({ artifact }) => artifact.id === omission?.source.artifactId);
    if (omission?.kind !== "omitted" || source === undefined) {
      throw new ReviewError("invalid-request", "That omission does not belong to this revision.");
    }
    text = source.artifact.content.slice(omission.source.range.utf16.start, omission.source.range.utf16.end);
  } else {
    if (request.sourceId !== undefined || request.transformationId !== undefined || request.evidenceId === undefined) {
      throw new ReviewError("invalid-request", "An evidence view requires only its exact occurrence ID.");
    }
    const span = document.context.evidenceManifest.find((item) => item.id === request.evidenceId);
    if (span === undefined) {
      throw new ReviewError("invalid-request", "That occurrence does not belong to this revision.");
    }
    text = span.content;
  }
  const index = createSourceIndex(text);
  let end = Math.min(text.length, request.offset + request.limit);
  if (end > 0 && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) {
    end -= 1;
  }
  if (request.offset > text.length || (request.offset > 0 && /[\uD800-\uDBFF]/.test(text[request.offset - 1] ?? ""))) {
    throw new ReviewError("invalid-request", "The text offset is outside this view or splits a Unicode scalar. Use the returned nextOffset.");
  }
  await assertCurrent(store, review);
  return {
    binding: review.binding, view: request.view, text: text.slice(request.offset, end),
    range: index.rangeFor(request.offset, end), totalUtf16: text.length, totalUtf8: index.byteLength,
    hash: hashText(text), nextOffset: end < text.length ? end : null,
  };
}

export function formatReceipt(summary: ReceiptSummary): string {
  const count = summary.tokenChange;
  const scoreLines = summary.schemaVersion === 1
    ? [
        summary.gate.sufficiency.statement,
        ...formatSufficiency(summary.gate.sufficiency).split("\n").slice(1),
        `Gate: ${summary.gate.decision}. ${summary.gate.reasons.join(" ")}`,
      ]
    : [
        evidenceCoverageStatement(summary.evidenceCoverage),
        ...evidenceCoverageMissing(summary.evidenceCoverage).map((item) => `- ${item}`),
        `Gate: ${summary.gate.decision}; enforcement ${summary.gate.enforcement}. ${summary.gate.reasons.join(" ")}`,
      ];
  return safeDisplay([
    "Context Overflow - local context receipt",
    summary.summary,
    "",
    ...scoreLines,
    "",
    `Review: ${summary.status}; readiness: ${summary.readiness.status}`,
    `Anchor: ${summary.binding.anchorCaseHandle}`,
    `Case: ${summary.binding.caseHandle}`,
    `Generation: ${summary.binding.generation}; revision: ${summary.binding.revision}`,
    `Package digest: ${summary.binding.packageDigest}`,
    `Payload digest: ${summary.binding.payloadDigest}`,
    `Rendered counts: ${count.before.count} -> ${count.after.count} tokens (${count.delta >= 0 ? "+" : ""}${count.delta}); ${count.after.tokenizer.name} v${count.after.tokenizer.version}; ${count.after.tokenizer.method}; model family ${count.after.tokenizer.modelFamily}.`,
    `Original source bytes: ${summary.original.utf8Bytes}; prepared payload bytes (including framing): ${summary.prepared.utf8Bytes}.`,
    `Evidence: ${summary.counts.evidence} occurrences (${summary.counts.visibleEvidence} visible, ${summary.counts.storedEvidence} stored); transformations: ${summary.counts.transformations}; warnings: ${summary.counts.warnings}; restored blocks: ${summary.counts.restorations}.`,
    `Signals: ${summary.signals.signals.map((item) => `${item.id}=${item.status}`).join(", ")}.`,
    ...(summary.readiness.status === "ready" ? [] : summary.readiness.reasons),
    ...summary.sources.map((source) => `Source ${source.id}: ${source.type}, ${source.utf8Bytes} bytes; ${source.hash}; omissions ${source.omissionCount}.`),
    "Inspect ledger pages and original/prepared text before deciding. Approval never invokes an agent.",
    "",
  ].join("\n"));
}

export async function retrieveReviewContent(store: ReviewStore, expectedAnchor: string, binding: ReviewBinding, input: ReviewRetrievalTarget): Promise<Uint8Array> {
  const target = ReviewRetrievalTargetSchema.parse(input);
  const review = await loadReview(store, expectedAnchor, binding);
  const { document, root } = review.preparation;
  let text: string | undefined;
  if (target.kind === "evidence") {
    text = document.context.evidenceManifest.find((span) => span.id === target.evidenceId)?.content;
  } else {
    const mapping = target.kind === "omission"
      ? document.mappings.find((item) => item.kind === "omitted" && item.transformationId === target.transformationId)
      : undefined;
    const reference = target.kind === "handle"
      ? document.context.retrievalIndex.find((item) => item.handle === target.handle)?.sources[0]
      : mapping?.source;
    const source = root.intake.sources.find(({ artifact }) => artifact.id === reference?.artifactId);
    if (reference !== undefined && source !== undefined) {
      text = source.artifact.content.slice(reference.range.utf16.start, reference.range.utf16.end);
    }
  }
  if (text === undefined) {
    throw new ReviewError("invalid-request", "That original, omission or evidence occurrence is not in the selected review.");
  }
  await assertCurrent(store, review);
  return Buffer.from(text, "utf8");
}
