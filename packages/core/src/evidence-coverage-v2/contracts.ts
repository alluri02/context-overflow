import { z } from "zod";
import {
  DescriptionSchema,
  HashSchema,
  IdentifierSchema,
} from "../source.js";
import { EvidenceIdSchema, RetrievalHandleSchema } from "../contracts.js";

export const EVIDENCE_COVERAGE_V2_LIMITS = Object.freeze({
  maxParameters: 64,
  maxCitationsPerParameter: 16,
  maxGateFailures: 32,
  maxDescriptionCharacters: 2_048,
});

export const EvidenceCoverageV2DescriptionSchema =
  DescriptionSchema.max(EVIDENCE_COVERAGE_V2_LIMITS.maxDescriptionCharacters);

export const EvidenceCoverageV2WorkflowSchema = z.enum(["ci-failure", "bug-fix"]);
export type EvidenceCoverageV2Workflow = z.infer<typeof EvidenceCoverageV2WorkflowSchema>;

export const EvidenceCoverageV2ParameterIdSchema = IdentifierSchema;
export type EvidenceCoverageV2ParameterId = z.infer<typeof EvidenceCoverageV2ParameterIdSchema>;

export const EvidenceCoverageV2StatusSchema = z.enum([
  "satisfied",
  "partial",
  "absent",
  "conflicting",
  "not-applicable",
]);
export type EvidenceCoverageV2Status = z.infer<typeof EvidenceCoverageV2StatusSchema>;

export const EvidenceCoverageV2IdentitySchema = z.strictObject({
  caseHandle: RetrievalHandleSchema,
  packageId: IdentifierSchema,
  packageDigest: HashSchema,
  payloadDigest: HashSchema,
  preparationRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  preparationDigest: HashSchema,
});
export type EvidenceCoverageV2Identity = z.infer<typeof EvidenceCoverageV2IdentitySchema>;

export const EvidenceCoverageV2IntegritySchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("validated") }),
  z.strictObject({ status: z.literal("failed"), reason: EvidenceCoverageV2DescriptionSchema }),
]);
export type EvidenceCoverageV2Integrity = z.infer<typeof EvidenceCoverageV2IntegritySchema>;

export const EvidenceCoverageV2ParameterAssessmentSchema = z.strictObject({
  id: EvidenceCoverageV2ParameterIdSchema,
  status: EvidenceCoverageV2StatusSchema,
  supportingEvidenceIds: z.array(EvidenceIdSchema)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxCitationsPerParameter)
    .refine((ids) => new Set(ids).size === ids.length, "Supporting evidence IDs must be unique."),
  finding: EvidenceCoverageV2DescriptionSchema,
  nextAction: EvidenceCoverageV2DescriptionSchema.nullable(),
});
export type EvidenceCoverageV2ParameterAssessment = z.infer<typeof EvidenceCoverageV2ParameterAssessmentSchema>;

export const CiFailureGateFactsSchema = z.strictObject({
  workflow: z.literal("ci-failure"),
  concreteFailurePresent: z.boolean(),
  targetInvestigationIdentified: z.boolean(),
  failureLocusIdentified: z.boolean(),
  criticalEvidenceComplete: z.boolean(),
  failureSequenceReconstructable: z.boolean(),
  criticalConflictsResolved: z.boolean(),
  rootCauseRequested: z.boolean(),
  causalEvidenceSupportsRootCause: z.boolean(),
});
export type CiFailureGateFacts = z.infer<typeof CiFailureGateFactsSchema>;

export const PrimaryFailurePointResolutionSchema = z.enum([
  "unique-readable",
  "ambiguous",
  "unresolved",
  "unreadable",
]);
export type PrimaryFailurePointResolution = z.infer<typeof PrimaryFailurePointResolutionSchema>;

export const SourceRevisionStatusSchema = z.enum(["compatible", "incompatible", "unknown"]);
export type SourceRevisionStatus = z.infer<typeof SourceRevisionStatusSchema>;

export const DependencyAvailabilitySchema = z.enum([
  "available",
  "partial",
  "noncritical-missing",
  "critical-missing",
]);
export type DependencyAvailability = z.infer<typeof DependencyAvailabilitySchema>;

export const BugFixGateFactsSchema = z.strictObject({
  workflow: z.literal("bug-fix"),
  observedFailurePresent: z.boolean(),
  causalConnectionSupported: z.boolean(),
  primaryFailurePointDerived: z.boolean(),
  primaryFailurePointResolution: PrimaryFailurePointResolutionSchema,
  sourceRevision: SourceRevisionStatusSchema,
  relevantSourceInspectable: z.boolean(),
  dependencyAvailability: DependencyAvailabilitySchema,
  criticalConflictsResolved: z.boolean(),
});
export type BugFixGateFacts = z.infer<typeof BugFixGateFactsSchema>;

export const EvidenceCoverageV2GateFactsSchema = z.discriminatedUnion("workflow", [
  CiFailureGateFactsSchema,
  BugFixGateFactsSchema,
]);
export type EvidenceCoverageV2GateFacts = z.infer<typeof EvidenceCoverageV2GateFactsSchema>;

export const NormalizedEvidenceCoverageV2AssessmentSchema = z.strictObject({
  method: z.literal("evidence-coverage-assessment-v2"),
  schemaVersion: z.literal(2),
  workflow: EvidenceCoverageV2WorkflowSchema,
  identity: EvidenceCoverageV2IdentitySchema,
  integrity: EvidenceCoverageV2IntegritySchema,
  parameters: z.array(EvidenceCoverageV2ParameterAssessmentSchema)
    .min(1)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxParameters)
    .refine((parameters) => new Set(parameters.map(({ id }) => id)).size === parameters.length,
      "Each parameter must be assessed exactly once."),
  gateFacts: EvidenceCoverageV2GateFactsSchema,
}).superRefine((assessment, context) => {
  if (assessment.workflow !== assessment.gateFacts.workflow) {
    context.addIssue({
      code: "custom",
      path: ["gateFacts", "workflow"],
      message: "Gate facts must belong to the selected workflow.",
    });
  }
});
export type NormalizedEvidenceCoverageV2Assessment = z.infer<typeof NormalizedEvidenceCoverageV2AssessmentSchema>;

export const EvidenceCoverageV2ParameterResultSchema = z.strictObject({
  ...EvidenceCoverageV2ParameterAssessmentSchema.shape,
  label: EvidenceCoverageV2DescriptionSchema,
  definition: EvidenceCoverageV2DescriptionSchema,
  baseWeight: z.number().int().positive().max(100),
  normalizedWeight: z.number().min(0).max(100),
  earnedPoints: z.number().min(0).max(100),
  conflict: z.boolean(),
});
export type EvidenceCoverageV2ParameterResult = z.infer<typeof EvidenceCoverageV2ParameterResultSchema>;

export const EvidenceCoverageV2GateFailureSchema = z.strictObject({
  id: IdentifierSchema,
  label: EvidenceCoverageV2DescriptionSchema,
  finding: EvidenceCoverageV2DescriptionSchema,
  nextAction: EvidenceCoverageV2DescriptionSchema,
});
export type EvidenceCoverageV2GateFailure = z.infer<typeof EvidenceCoverageV2GateFailureSchema>;

export const EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE =
  "Shadow recommendation only. Evidence sufficiency v1 remains authoritative for enforcement, approval, and handoff." as const;

export const EvidenceCoverageV2UnavailableSchema = z.strictObject({
  method: z.literal("evidence-coverage-v2"),
  schemaVersion: z.literal(2),
  status: z.literal("unavailable"),
  reason: z.enum(["optimizer-assessment-not-provided", "optimizer-assessment-invalid"]),
  authority: z.literal(EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE),
});
export type EvidenceCoverageV2Unavailable = z.infer<typeof EvidenceCoverageV2UnavailableSchema>;

export interface EvidenceCoverageV2BindingContext {
  readonly identity: EvidenceCoverageV2Identity;
  readonly evidenceIds: readonly string[];
}
