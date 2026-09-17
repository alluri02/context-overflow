import { z } from "zod";
import { IntakeOutputSchema } from "./intake.js";
import { PreparedContextSchema } from "./preparation.js";
import { SufficiencyReportSchema } from "./sufficiency.js";
import { EvidenceCoverageV2ProjectionSchema } from "./evidence-coverage-v2/index.js";
import { TokenChangeSchema, TokenCountSchema } from "./tokenizer.js";
import {
  EvidenceContractSchema,
  ClassifierVersionSchema,
  PipelineClassificationEnvelopeSchema,
  type PipelineClassificationEnvelope,
  TaskBindingSchema,
  WorkflowClassificationSchema,
  WorkflowSourceBindingSchema,
} from "./workflow-contracts.js";
import { DescriptionSchema, HashSchema, IdentifierSchema, TextSchema, hashText } from "./source.js";
import { EvidenceIdSchema, SourceReferenceSchema } from "./contracts.js";
import {
  OriginalAnalysisProjectionSchema,
  OriginalObservationIdSchema,
  AuthorizedSourceComparisonSchema,
} from "./pipeline-analysis-contracts.js";

const NonnegativeIntegerSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const BoundedReasonSchema = IdentifierSchema.max(96);

export const PipelineSchemaVersionSchema = z.literal(1);
export const PipelinePolicyIdentitySchema = z.strictObject({
  classifierVersion: ClassifierVersionSchema,
  analysisVersion: z.literal("analysis-v1"),
  reductionPolicy: z.strictObject({ id: z.literal("reversible"), version: z.literal("v1") }),
  protectionVersion: z.enum(["passthrough-v1", "evidence-protection-v1"]),
  verificationVersion: z.enum(["passthrough-v1", "evidence-integrity-v1"]),
});
export type PipelinePolicyIdentity = z.infer<typeof PipelinePolicyIdentitySchema>;

export const PipelineStageSchema = z.enum([
  "classify",
  "analyze",
  "optimize-noise",
  "optimize-gap",
  "optimize-conflict",
  "protect",
  "verify",
  "evidence-coverage-v2",
  "legacy-score",
]);
export type PipelineStage = z.infer<typeof PipelineStageSchema>;
export const PIPELINE_STAGE_ORDER: readonly PipelineStage[] = [
  "classify", "analyze", "optimize-noise", "optimize-gap", "optimize-conflict",
  "protect", "verify", "evidence-coverage-v2", "legacy-score",
];

export const EvaluationOutcomeSchema = z.enum([
  "detected",
  "not-detected",
  "not-applicable",
  "insufficient-evidence",
  "not-evaluated",
  "error",
]);
export type EvaluationOutcome = z.infer<typeof EvaluationOutcomeSchema>;
export const EvidenceCoverageStatusSchema = z.enum(["present", "partial", "absent", "unknown"]);
export type EvidenceCoverageStatus = z.infer<typeof EvidenceCoverageStatusSchema>;
export const FindingCategorySchema = z.enum(["noise", "gap", "conflict"]);
export type FindingCategory = z.infer<typeof FindingCategorySchema>;
export const DetectorIdSchema = z.enum([
  "CQ-01", "CQ-02", "CQ-03", "CQ-04", "CQ-05", "CQ-06", "CQ-07", "legacy-conflict",
]);
export type DetectorId = z.infer<typeof DetectorIdSchema>;

export const FailureBindingSchema = z.strictObject({
  failureId: z.string().regex(/^failure(?::[A-Za-z0-9][A-Za-z0-9._-]*)?:\d+$/).or(IdentifierSchema),
  sourceId: IdentifierSchema,
});
export type FailureBinding = z.infer<typeof FailureBindingSchema>;

export const OriginalAnalysisSchema = z.strictObject({
  schemaVersion: z.literal(1),
  analysisVersion: IdentifierSchema,
  task: TaskBindingSchema,
  sources: z.array(WorkflowSourceBindingSchema).max(32),
  routing: z.enum(["ci-failure", "bug-fix"]).optional(),
  citations: z.array(SourceReferenceSchema).max(256),
  failures: z.array(FailureBindingSchema).max(256),
  observationIds: z.array(OriginalObservationIdSchema).max(512),
  authorizedSourceComparisons: z.array(AuthorizedSourceComparisonSchema).max(32).optional(),
  projection: OriginalAnalysisProjectionSchema.optional(),
}).superRefine((analysis, context) => {
  const sourceIds = analysis.sources.map(({ sourceId }) => sourceId);
  if (new Set(sourceIds).size !== sourceIds.length) {
    context.addIssue({ code: "custom", path: ["sources"], message: "Original analysis source bindings must be unique." });
  }
  const failureIds = analysis.failures.map(({ failureId }) => failureId);
  if (new Set(failureIds).size !== failureIds.length) {
    context.addIssue({ code: "custom", path: ["failures"], message: "Failure IDs must be unique." });
  }
  const observationIds = analysis.observationIds;
  if (new Set(observationIds).size !== observationIds.length) {
    context.addIssue({ code: "custom", path: ["observationIds"], message: "Observation IDs must be unique." });
  }
  const declarationIds = analysis.projection?.contradictions.declarations.map(({ declarationId }) => declarationId) ?? [];
  if (new Set(declarationIds).size !== declarationIds.length) {
    context.addIssue({ code: "custom", path: ["projection", "contradictions"], message: "Contradiction declaration IDs must be unique." });
  }
  for (const comparison of analysis.authorizedSourceComparisons ?? []) {
    const captured = analysis.sources.find(({ sourceId }) => sourceId === comparison.captured.sourceId);
    if (captured === undefined || captured.hash !== comparison.captured.hash) {
      context.addIssue({
        code: "custom",
        path: ["authorizedSourceComparisons"],
        message: `Captured comparison source ${comparison.captured.sourceId} is not bound to the original analysis.`,
      });
    }
  }
  const comparisonKeys = (analysis.authorizedSourceComparisons ?? [])
    .map(({ captured, current }) => `${captured.sourceId}|${current.sourceId}`);
  if (new Set(comparisonKeys).size !== comparisonKeys.length) {
    context.addIssue({ code: "custom", path: ["authorizedSourceComparisons"], message: "Source comparison bindings must be unique." });
  }
});
export type OriginalAnalysis = z.infer<typeof OriginalAnalysisSchema>;

export const CqEvaluationSchema = z.strictObject({
  detectorId: DetectorIdSchema,
  detectorVersion: IdentifierSchema,
  category: FindingCategorySchema,
  outcome: EvaluationOutcomeSchema,
  reasonCodes: z.array(BoundedReasonSchema).min(1).max(16),
  findingIds: z.array(IdentifierSchema).max(64),
  observedFactReferences: z.array(OriginalObservationIdSchema).max(128),
  appliedTransformationIds: z.array(IdentifierSchema).max(128),
}).superRefine((evaluation, context) => {
  if (new Set(evaluation.findingIds).size !== evaluation.findingIds.length) {
    context.addIssue({ code: "custom", path: ["findingIds"], message: "Finding IDs must be unique within an evaluation." });
  }
  if (evaluation.category !== "noise" && evaluation.appliedTransformationIds.length !== 0) {
    context.addIssue({ code: "custom", path: ["appliedTransformationIds"], message: "Only Noise evaluations may apply transformations." });
  }
});
export type CqEvaluation = z.infer<typeof CqEvaluationSchema>;

export const FindingSchema = z.strictObject({
  findingId: IdentifierSchema,
  detectorId: DetectorIdSchema,
  category: FindingCategorySchema,
  authority: z.literal("deterministic"),
  requirementId: IdentifierSchema.nullable(),
  factKind: IdentifierSchema.nullable(),
  failure: FailureBindingSchema.nullable(),
  citations: z.array(SourceReferenceSchema).min(1).max(64),
  evidenceCoverage: EvidenceCoverageStatusSchema.nullable(),
  suggestedNextEvidence: z.array(DescriptionSchema).max(8),
}).superRefine((finding, context) => {
  if ((finding.requirementId === null) === (finding.factKind === null)) {
    context.addIssue({ code: "custom", path: ["requirementId"], message: "A finding identifies exactly one requirement or fact kind." });
  }
});
export type Finding = z.infer<typeof FindingSchema>;

export const PreparationBindingSchema = z.strictObject({
  caseHandle: z.string().regex(/^blob:sha256:[0-9a-f]{64}$/),
  preparedTextHash: HashSchema,
});
export type PreparationBinding = z.infer<typeof PreparationBindingSchema>;

export const CompressionOperationSchema = z.strictObject({
  transformationId: IdentifierSchema,
  operation: z.enum(["collapse-repetition", "fold-success", "reduce-boilerplate", "scope-omission", "restore"]),
  cq: DetectorIdSchema,
  reason: DescriptionSchema,
  originalRanges: z.array(SourceReferenceSchema).min(1).max(64),
  retrievalHandles: z.array(z.string().regex(/^blob:sha256:[0-9a-f]{64}$/)).max(64),
  retainedRepresentatives: z.array(SourceReferenceSchema).max(64),
});
export type CompressionOperation = z.infer<typeof CompressionOperationSchema>;

export const CompressionMetadataSchema = z.strictObject({
  schemaVersion: z.literal(1),
  policy: z.strictObject({ id: z.literal("reversible"), version: z.literal("v1") }),
  sources: z.array(WorkflowSourceBindingSchema).max(32),
  task: TaskBindingSchema,
  tokenizer: z.object({ before: TokenCountSchema, after: TokenCountSchema }),
  tokenChange: TokenChangeSchema,
  bytes: z.strictObject({ before: NonnegativeIntegerSchema, after: NonnegativeIntegerSchema }),
  operations: z.array(CompressionOperationSchema).max(4096),
  protectedEvidenceIds: z.array(EvidenceIdSchema).max(4096),
  outcome: z.enum(["reduced", "unchanged", "expanded"]),
  reasons: z.array(DescriptionSchema).max(32),
}).superRefine((metadata, context) => {
  const ids = metadata.operations.map(({ transformationId }) => transformationId);
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: "custom", path: ["operations"], message: "Compression transformation IDs must be unique." });
  }
});
export type CompressionMetadata = z.infer<typeof CompressionMetadataSchema>;

const EvaluationSetSchema = z.array(CqEvaluationSchema).length(8).superRefine((evaluations, context) => {
  const ids = evaluations.map(({ detectorId }) => detectorId);
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: "custom", path: ["detectorId"], message: "A pipeline has exactly one evaluation per detector." });
  }
});

export const NoiseResultSchema = z.strictObject({
  originalInputBinding: z.strictObject({ task: TaskBindingSchema, sources: z.array(WorkflowSourceBindingSchema).max(32) }),
  canonicalPreparationBinding: PreparationBindingSchema,
  preparedContext: PreparedContextSchema,
  reducedTextHash: HashSchema,
  cqEvaluations: EvaluationSetSchema,
  compression: CompressionMetadataSchema,
}).superRefine((noise, context) => {
  if (noise.reducedTextHash !== noise.canonicalPreparationBinding.preparedTextHash) {
    context.addIssue({
      code: "custom",
      path: ["reducedTextHash"],
      message: "Reduced text hash must match the canonical preparation binding.",
    });
  }
});
export type NoiseResult = z.infer<typeof NoiseResultSchema>;

export const OptimizationResultSchema = z.strictObject({
  classification: WorkflowClassificationSchema,
  evidenceContract: EvidenceContractSchema.nullable(),
  classificationEnvelope: PipelineClassificationEnvelopeSchema.optional(),
  originalAnalysis: OriginalAnalysisSchema,
  noise: NoiseResultSchema,
  gapEvaluations: z.array(CqEvaluationSchema).max(2),
  gapFindings: z.array(FindingSchema).max(128),
  conflictEvaluations: z.array(CqEvaluationSchema).max(2),
  conflictFindings: z.array(FindingSchema).max(128),
  orderedStageOutcomes: z.array(PipelineStageSchema).max(8),
}).superRefine((result, context) => {
  if (result.classification.status === "classified" && result.evidenceContract === null) {
    context.addIssue({ code: "custom", path: ["evidenceContract"], message: "Classified workflows require an evidence contract." });
  }
  const envelope = result.classificationEnvelope;
  if (envelope !== undefined) {
    const analysisSources = result.originalAnalysis.sources.map(({ sourceId, hash }) => ({ id: sourceId, hash }));
    if (envelope.binary.inputBinding.taskHash !== result.originalAnalysis.task.hash
      || JSON.stringify(envelope.binary.inputBinding.sourceBindings) !== JSON.stringify(analysisSources)) {
      context.addIssue({
        code: "custom",
        path: ["classificationEnvelope"],
        message: "Optimization classification envelope must bind to the original analysis.",
      });
    }
    if (result.originalAnalysis.routing !== undefined
      && envelope.routing.kind !== result.originalAnalysis.routing) {
      context.addIssue({
        code: "custom",
        path: ["classificationEnvelope", "routing", "kind"],
        message: "Optimization classification envelope routing must match original analysis.",
      });
    }
  }
  if (result.orderedStageOutcomes.join("|") !== "classify|analyze|optimize-noise|optimize-gap|optimize-conflict") {
    context.addIssue({ code: "custom", path: ["orderedStageOutcomes"], message: "Optimization stages must be recorded in canonical order." });
  }
  const findingIds = [...result.gapFindings, ...result.conflictFindings].map(({ findingId }) => findingId);
  if (new Set(findingIds).size !== findingIds.length) {
    context.addIssue({ code: "custom", path: ["gapFindings"], message: "Finding IDs must be unique across all optimizer categories." });
  }
});
export type OptimizationResult = z.infer<typeof OptimizationResultSchema>;

const ContextSignalIdSchema = z.enum([
  "CQ-01", "CQ-02", "CQ-03", "CQ-04", "CQ-05", "CQ-06", "CQ-07",
]);

export const ContextAssessmentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  classification: z.enum(["ci_failure", "bug_fix"]),
  intentConfidence: z.number().min(0).max(1),
  reason: DescriptionSchema,
  tokens: z.strictObject({
    original: NonnegativeIntegerSchema,
    final: NonnegativeIntegerSchema,
    reduced: NonnegativeIntegerSchema,
    reducedPercent: z.number().int().min(0).max(100),
  }),
  signals: z.array(z.strictObject({
    id: ContextSignalIdSchema,
    hit: z.boolean(),
  })).length(7),
  missingOrIncompleteEvidence: z.array(z.strictObject({
    findingId: IdentifierSchema,
    detectorId: DetectorIdSchema,
    requirement: IdentifierSchema,
    status: z.enum(["absent", "partial"]),
    description: DescriptionSchema,
    suggestedNextEvidence: z.array(DescriptionSchema).max(8),
  })).max(128),
}).superRefine((assessment, context) => {
  const signalIds = assessment.signals.map(({ id }) => id);
  if (new Set(signalIds).size !== signalIds.length) {
    context.addIssue({ code: "custom", path: ["signals"], message: "Context assessment signal IDs must be unique." });
  }
  if (assessment.tokens.reduced !== Math.max(0, assessment.tokens.original - assessment.tokens.final)) {
    context.addIssue({ code: "custom", path: ["tokens", "reduced"], message: "Reduced tokens must equal the nonnegative original-to-final difference." });
  }
});
export type ContextAssessment = z.infer<typeof ContextAssessmentSchema>;

const CONTEXT_SIGNAL_IDS = ContextSignalIdSchema.options;

export function createContextAssessment(optimization: OptimizationResult): ContextAssessment {
  const parsed = OptimizationResultSchema.parse(optimization);
  const binary = parsed.classificationEnvelope?.binary;
  if (binary === undefined) {
    throw new TypeError("A binary classification envelope is required to create a context assessment.");
  }
  const evaluations = new Map(parsed.noise.cqEvaluations.map((evaluation) => [evaluation.detectorId, evaluation]));
  for (const evaluation of [...parsed.gapEvaluations, ...parsed.conflictEvaluations]) {
    evaluations.set(evaluation.detectorId, evaluation);
  }
  const original = parsed.noise.compression.tokenChange.before.count;
  const final = parsed.noise.compression.tokenChange.after.count;
  const reduced = Math.max(0, original - final);
  return ContextAssessmentSchema.parse({
    schemaVersion: 1,
    classification: binary.label,
    intentConfidence: binary.confidence,
    reason: binary.reason,
    tokens: {
      original,
      final,
      reduced,
      reducedPercent: original === 0 ? 0 : Math.round((reduced / original) * 100),
    },
    signals: CONTEXT_SIGNAL_IDS.map((id) => ({
      id,
      hit: evaluations.get(id)?.outcome === "detected",
    })),
    missingOrIncompleteEvidence: parsed.gapFindings.flatMap((finding) => {
      if (finding.evidenceCoverage !== "absent" && finding.evidenceCoverage !== "partial") return [];
      const requirement = finding.requirementId ?? finding.factKind;
      if (requirement === null) return [];
      const state = finding.evidenceCoverage === "absent" ? "Missing" : "Incomplete";
      return [{
        findingId: finding.findingId,
        detectorId: finding.detectorId,
        requirement,
        status: finding.evidenceCoverage,
        description: `${state} evidence for ${requirement}.`,
        suggestedNextEvidence: finding.suggestedNextEvidence,
      }];
    }),
  });
}

export interface OptimizationInput {
  readonly classification: z.infer<typeof WorkflowClassificationSchema>;
  readonly evidenceContract: z.infer<typeof EvidenceContractSchema> | null;
  readonly intake: z.infer<typeof IntakeOutputSchema>;
  readonly originalAnalysis: OriginalAnalysis;
  readonly classificationEnvelope?: PipelineClassificationEnvelope;
}

export interface ProtectionInput {
  readonly optimization: OptimizationResult;
}

export interface VerificationInput {
  readonly capturedIntake: Readonly<z.infer<typeof IntakeOutputSchema>>;
  readonly originalAnalysis: Readonly<OriginalAnalysis>;
  readonly optimization: OptimizationResult;
  readonly protection: ProtectionResult;
  readonly currentReview: Readonly<{
    generation: string;
    revision: number;
    preparation: PreparationBinding;
  }>;
  readonly currentPolicy: Readonly<PipelinePolicyIdentity>;
}

export interface LegacyScoreInput {
  readonly intake: z.infer<typeof IntakeOutputSchema>;
  readonly preparedContext: z.infer<typeof PreparedContextSchema>;
  readonly optimization?: OptimizationResult;
}

const PassthroughProtectionResultSchema = z.strictObject({
  implementation: z.literal("passthrough-v1"),
  status: z.literal("not-implemented"),
  input: OptimizationResultSchema,
});

const EvidenceProtectionResultSchema = z.strictObject({
  implementation: z.literal("evidence-protection-v1"),
  status: z.literal("protected"),
  requiredEvidenceIds: z.array(EvidenceIdSchema).max(4096)
    .refine((ids) => new Set(ids).size === ids.length, "Required evidence IDs must be unique."),
  input: OptimizationResultSchema,
}).superRefine((result, context) => {
  const expected = result.input.noise.compression.protectedEvidenceIds;
  const manifest = result.input.noise.preparedContext.context.evidenceManifest
    .map(({ id }) => id);
  if (JSON.stringify(result.requiredEvidenceIds) !== JSON.stringify(expected)
    || JSON.stringify(result.requiredEvidenceIds) !== JSON.stringify(manifest)) {
    context.addIssue({
      code: "custom",
      path: ["requiredEvidenceIds"],
      message: "Protection must bind the optimizer's exact complete canonical evidence manifest.",
    });
  }
});

export const ProtectionResultSchema = z.discriminatedUnion("implementation", [
  PassthroughProtectionResultSchema,
  EvidenceProtectionResultSchema,
]);
export type ProtectionResult = z.infer<typeof ProtectionResultSchema>;

const PassthroughVerificationResultSchema = z.strictObject({
  implementation: z.literal("passthrough-v1"),
  status: z.literal("not-implemented"),
  decision: z.literal("not-evaluated"),
  verificationScore: z.null(),
  input: PassthroughProtectionResultSchema,
});

const IntegrityMeasurementsSchema = z.strictObject({
  requiredEvidence: z.number().int().nonnegative().max(4096),
  preservedEvidence: z.number().int().nonnegative().max(4096),
  exactEvidence: z.number().int().nonnegative().max(4096),
  provenanceEvidence: z.number().int().nonnegative().max(4096),
  protectedEvidenceRecall: z.number().min(0).max(1),
  protectedEvidenceExactness: z.number().min(0).max(1),
  sourceProvenanceRetention: z.number().min(0).max(1),
});

const EvidenceIntegrityVerificationResultSchema = z.strictObject({
  implementation: z.literal("evidence-integrity-v1"),
  status: z.literal("verified"),
  decision: z.enum(["passed", "failed"]),
  verificationScore: z.union([z.literal(0), z.literal(1)]),
  failures: z.array(DescriptionSchema).max(64),
  measurements: IntegrityMeasurementsSchema,
  input: EvidenceProtectionResultSchema,
}).superRefine((result, context) => {
  const passed = result.failures.length === 0
    && result.measurements.protectedEvidenceRecall === 1
    && result.measurements.protectedEvidenceExactness === 1
    && result.measurements.sourceProvenanceRetention === 1;
  if (result.decision !== (passed ? "passed" : "failed")
    || result.verificationScore !== (passed ? 1 : 0)) {
    context.addIssue({
      code: "custom",
      path: ["decision"],
      message: "Integrity decision and score must agree with exact verification measurements and failures.",
    });
  }
});

export const VerificationResultSchema = z.discriminatedUnion("implementation", [
  PassthroughVerificationResultSchema,
  EvidenceIntegrityVerificationResultSchema,
]);
export type VerificationResult = z.infer<typeof VerificationResultSchema>;

export const ProjectionBindingSchema = z.strictObject({
  kind: z.enum(["automatic-conversation", "configured-handoff", "manual"]),
  policyVersion: IdentifierSchema,
  textHash: HashSchema,
  text: TextSchema,
});
export type ProjectionBinding = z.infer<typeof ProjectionBindingSchema>;

export const AssessmentBodySchema = z.strictObject({
  schemaVersion: z.literal(1),
  policy: PipelinePolicyIdentitySchema,
  task: TaskBindingSchema,
  sources: z.array(WorkflowSourceBindingSchema).max(32),
  preparation: PreparationBindingSchema,
  classification: WorkflowClassificationSchema,
  classificationEnvelope: PipelineClassificationEnvelopeSchema.optional(),
  originalAnalysis: OriginalAnalysisSchema,
  optimization: OptimizationResultSchema,
  contextAssessment: ContextAssessmentSchema.optional(),
  protection: ProtectionResultSchema,
  verification: VerificationResultSchema,
  legacyScore: SufficiencyReportSchema,
  scoreSource: z.enum(["legacy-sufficiency-v1", "evidence-coverage-v2"]),
  evidenceCoverageV2: EvidenceCoverageV2ProjectionSchema.optional(),
  projection: ProjectionBindingSchema,
  baseReviewBinding: z.strictObject({
    generation: z.uuid(),
    revision: z.number().int().positive(),
    preparation: PreparationBindingSchema,
  }),
}).superRefine((assessment, context) => {
  const envelope = assessment.classificationEnvelope;
  if (envelope === undefined && assessment.policy.classifierVersion.startsWith("binary-workflow-rules-")) {
    context.addIssue({
      code: "custom",
      path: ["classificationEnvelope"],
      message: "Binary classifier policy identity requires the binary classification envelope.",
    });
  }
  if (envelope !== undefined && assessment.policy.classifierVersion !== envelope.binary.classifierVersion) {
    context.addIssue({
      code: "custom",
      path: ["policy", "classifierVersion"],
      message: "Pipeline policy classifier identity must match the persisted classification envelope.",
    });
  }
  const coverage = assessment.evidenceCoverageV2;
  if (assessment.scoreSource === "evidence-coverage-v2"
    && coverage?.status !== "available") {
    context.addIssue({
      code: "custom",
      path: ["scoreSource"],
      message: "Evidence Coverage v2 can be authoritative only when its bound result is available.",
    });
  }
  if (coverage?.status === "available") {
    const document = assessment.optimization.noise.preparedContext;
    if (coverage.identity.caseHandle !== assessment.preparation.caseHandle
      || coverage.identity.packageId !== document.context.id
      || coverage.identity.packageDigest !== hashText(JSON.stringify(document))
      || coverage.identity.payloadDigest !== assessment.preparation.preparedTextHash) {
      context.addIssue({
        code: "custom",
        path: ["evidenceCoverageV2", "identity"],
        message: "Evidence Coverage v2 must bind to the assessment's exact prepared package and reduced prompt.",
      });
    }
    const integrityPassed = assessment.verification.implementation === "evidence-integrity-v1"
      && assessment.verification.decision === "passed";
    if ((coverage.integrity.status === "validated") !== integrityPassed) {
      context.addIssue({
        code: "custom",
        path: ["evidenceCoverageV2", "integrity"],
        message: "Evidence Coverage v2 integrity must agree with pipeline verification.",
      });
    }
  }
});
export type AssessmentBody = z.infer<typeof AssessmentBodySchema>;

export const PipelineAssessmentSchema = z.strictObject({
  body: AssessmentBodySchema,
  digest: HashSchema,
}).superRefine((assessment, context) => {
  if (Object.prototype.hasOwnProperty.call(assessment.body, "digest")) {
    context.addIssue({ code: "custom", path: ["body"], message: "Assessment body must not contain its own digest." });
  }
});
export type PipelineAssessment = z.infer<typeof PipelineAssessmentSchema>;
