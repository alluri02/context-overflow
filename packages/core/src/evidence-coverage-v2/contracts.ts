import { z } from "zod";
import {
  EvidenceCategorySchema,
  EvidenceIdSchema,
  RetrievalHandleSchema,
} from "../contracts.js";
import { IntentClassificationSchema } from "../intake.js";
import {
  DescriptionSchema,
  HashSchema,
  IdentifierSchema,
  SourceRangeSchema,
  evidenceIdFor,
} from "../source.js";

export const EVIDENCE_COVERAGE_V2_LIMITS = Object.freeze({
  maxParameters: 64,
  maxProvenance: 128,
  maxProvenancePerFact: 16,
  maxCitationsPerParameter: 16,
  maxCitedOccurrences: 256,
  maxGateFailures: 32,
  maxDescriptionsPerFact: 32,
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

export const EvidenceCoverageV2EvidenceOccurrenceSchema = z.strictObject({
  evidenceId: EvidenceIdSchema,
  sourceId: IdentifierSchema,
  range: SourceRangeSchema,
  category: EvidenceCategorySchema,
  hash: HashSchema,
}).superRefine((occurrence, context) => {
  if (occurrence.evidenceId !== evidenceIdFor(
    occurrence.sourceId,
    occurrence.range,
    occurrence.category,
  )) {
    context.addIssue({
      code: "custom",
      path: ["evidenceId"],
      message: "Evidence occurrence ID must bind the exact source, range, and category.",
    });
  }
});
export type EvidenceCoverageV2EvidenceOccurrence =
  z.infer<typeof EvidenceCoverageV2EvidenceOccurrenceSchema>;

export const EvidenceCoverageV2SourceRevisionStatusSchema = z.enum([
  "compatible",
  "incompatible",
  "unknown",
  "unverifiable",
]);
export type EvidenceCoverageV2SourceRevisionStatus =
  z.infer<typeof EvidenceCoverageV2SourceRevisionStatusSchema>;

export const EvidenceCoverageV2DependencyAvailabilitySchema = z.enum([
  "available",
  "partial",
  "noncritical-missing",
  "critical-missing",
]);
export type EvidenceCoverageV2DependencyAvailability =
  z.infer<typeof EvidenceCoverageV2DependencyAvailabilitySchema>;

const ProvenanceIdSchema = IdentifierSchema;
const ProvenanceIdsSchema = z.array(ProvenanceIdSchema)
  .max(EVIDENCE_COVERAGE_V2_LIMITS.maxProvenancePerFact)
  .refine((ids) => new Set(ids).size === ids.length, "Fact provenance IDs must be unique.");
const DescriptionsSchema = z.array(EvidenceCoverageV2DescriptionSchema)
  .max(EVIDENCE_COVERAGE_V2_LIMITS.maxDescriptionsPerFact);

export const EvidenceCoverageV2FailureCoverageRecordSchema = z.strictObject({
  failureId: z.string().regex(/^failure(?::[A-Za-z0-9][A-Za-z0-9._-]*)?:\d+$/),
  sourceId: IdentifierSchema,
  status: z.enum(["satisfied", "partial", "absent", "conflicting"]),
  evidenceIds: z.array(EvidenceIdSchema)
    .max(64)
    .refine((ids) => new Set(ids).size === ids.length, "Failure evidence IDs must be unique."),
  reasonCodes: z.array(IdentifierSchema)
    .max(16)
    .refine((ids) => new Set(ids).size === ids.length, "Failure reason codes must be unique."),
});
export type EvidenceCoverageV2FailureCoverageRecord =
  z.infer<typeof EvidenceCoverageV2FailureCoverageRecordSchema>;

const FailureCoverageRecordsSchema = z.array(EvidenceCoverageV2FailureCoverageRecordSchema)
  .max(256)
  .refine(
    (records) => new Set(records.map(({ failureId }) => failureId)).size === records.length,
    "Failure coverage records must identify unique failures.",
  );

export const EvidenceCoverageV2EvidenceSetBindingSchema = z.strictObject({
  totalOccurrenceCount: z.number().int().nonnegative().max(65_536),
  evaluatedOccurrenceCount: z.number().int().nonnegative().max(65_536),
  digest: HashSchema,
  exemplarEvidenceIds: z.array(EvidenceIdSchema)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxCitedOccurrences)
    .refine((ids) => new Set(ids).size === ids.length, "Exemplar evidence IDs must be unique."),
  truncated: z.boolean(),
}).superRefine((binding, context) => {
  if (binding.evaluatedOccurrenceCount > binding.totalOccurrenceCount) {
    context.addIssue({
      code: "custom",
      path: ["evaluatedOccurrenceCount"],
      message: "Evaluated evidence occurrences cannot exceed the bound evidence set.",
    });
  }
  if (!binding.truncated && binding.evaluatedOccurrenceCount !== binding.totalOccurrenceCount) {
    context.addIssue({
      code: "custom",
      path: ["truncated"],
      message: "A complete evidence-set evaluation must account for every occurrence.",
    });
  }
});
export type EvidenceCoverageV2EvidenceSetBinding =
  z.infer<typeof EvidenceCoverageV2EvidenceSetBindingSchema>;

export const EvidenceCoverageV2RequestProvenanceSchema = z.strictObject({
  id: ProvenanceIdSchema,
  kind: z.literal("request-classification"),
  requestDigest: HashSchema,
  classification: IntentClassificationSchema,
  requestedOutcome: z.enum(["ci-diagnosis", "bug-fix"]),
});

export const EvidenceCoverageV2VisibleEvidenceProvenanceSchema = z.strictObject({
  id: ProvenanceIdSchema,
  kind: z.literal("visible-evidence"),
  occurrence: EvidenceCoverageV2EvidenceOccurrenceSchema,
});

export const EvidenceCoverageV2RetrievedEvidenceProvenanceSchema = z.strictObject({
  id: ProvenanceIdSchema,
  kind: z.literal("verified-retrieval"),
  occurrence: EvidenceCoverageV2EvidenceOccurrenceSchema,
  retrievalHandle: RetrievalHandleSchema,
});

export const EvidenceCoverageV2RunRevisionProvenanceSchema = z.strictObject({
  id: ProvenanceIdSchema,
  kind: z.literal("run-revision"),
  provider: IdentifierSchema,
  repository: EvidenceCoverageV2DescriptionSchema.nullable(),
  ref: EvidenceCoverageV2DescriptionSchema.nullable(),
  sha: EvidenceCoverageV2DescriptionSchema.nullable(),
  workflow: EvidenceCoverageV2DescriptionSchema.nullable(),
  runId: EvidenceCoverageV2DescriptionSchema.nullable(),
  attempt: EvidenceCoverageV2DescriptionSchema.nullable(),
  job: EvidenceCoverageV2DescriptionSchema.nullable(),
  capturedAt: EvidenceCoverageV2DescriptionSchema.nullable(),
  failingRevision: EvidenceCoverageV2DescriptionSchema.nullable(),
  sourceRevision: EvidenceCoverageV2DescriptionSchema.nullable(),
  compatibility: EvidenceCoverageV2SourceRevisionStatusSchema,
});

export const EvidenceCoverageV2SourceResolutionProvenanceSchema = z.strictObject({
  id: ProvenanceIdSchema,
  kind: z.literal("authorized-source-resolution"),
  resolver: IdentifierSchema,
  authorizationScopeDigest: HashSchema,
  sourcePath: EvidenceCoverageV2DescriptionSchema,
  symbol: EvidenceCoverageV2DescriptionSchema.nullable(),
  range: SourceRangeSchema.nullable(),
  sourceHash: HashSchema,
  diagnosticEvidenceIds: z.array(EvidenceIdSchema)
    .min(1)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxCitationsPerParameter)
    .refine((ids) => new Set(ids).size === ids.length, "Diagnostic evidence IDs must be unique."),
  candidateCount: z.number().int().min(1).max(1_024),
  readable: z.boolean(),
  inspectable: z.boolean(),
  resolutionComplete: z.boolean(),
  revisionStatus: EvidenceCoverageV2SourceRevisionStatusSchema,
});

export const EvidenceCoverageV2DependencyResolutionProvenanceSchema = z.strictObject({
  id: ProvenanceIdSchema,
  kind: z.literal("authorized-dependency-resolution"),
  resolver: IdentifierSchema,
  authorizationScopeDigest: HashSchema,
  availability: EvidenceCoverageV2DependencyAvailabilitySchema,
  relevantDependencies: DescriptionsSchema,
  resolvedDependencies: DescriptionsSchema,
  missingNoncriticalDependencies: DescriptionsSchema,
  missingCriticalDependencies: DescriptionsSchema,
}).superRefine((resolution, context) => {
  const relevant = new Set(resolution.relevantDependencies);
  const resolved = new Set(resolution.resolvedDependencies);
  const noncritical = new Set(resolution.missingNoncriticalDependencies);
  const critical = new Set(resolution.missingCriticalDependencies);
  if (relevant.size !== resolution.relevantDependencies.length
    || resolved.size !== resolution.resolvedDependencies.length
    || noncritical.size !== resolution.missingNoncriticalDependencies.length
    || critical.size !== resolution.missingCriticalDependencies.length) {
    context.addIssue({ code: "custom", message: "Dependency resolution lists must be unique." });
  }
  if ([...resolved, ...noncritical, ...critical].some((dependency) => !relevant.has(dependency))) {
    context.addIssue({
      code: "custom",
      message: "Resolved and missing dependencies must belong to the bounded relevant dependency set.",
    });
  }
  const accountedFor = new Set([...resolved, ...noncritical, ...critical]);
  if (resolution.availability !== "partial" && accountedFor.size !== relevant.size) {
    context.addIssue({
      code: "custom",
      message: "Every relevant dependency must be classified as resolved, noncritical-missing, or critical-missing.",
    });
  }
  const expected = critical.size > 0 ? "critical-missing"
    : noncritical.size > 0 ? "noncritical-missing"
      : accountedFor.size < relevant.size ? "partial" : "available";
  if (resolution.availability !== expected) {
    context.addIssue({
      code: "custom",
      path: ["availability"],
      message: "Dependency availability must agree with the resolved and missing dependency sets.",
    });
  }
});

export const EvidenceCoverageV2ProvenanceSchema = z.discriminatedUnion("kind", [
  EvidenceCoverageV2RequestProvenanceSchema,
  EvidenceCoverageV2VisibleEvidenceProvenanceSchema,
  EvidenceCoverageV2RetrievedEvidenceProvenanceSchema,
  EvidenceCoverageV2RunRevisionProvenanceSchema,
  EvidenceCoverageV2SourceResolutionProvenanceSchema,
  EvidenceCoverageV2DependencyResolutionProvenanceSchema,
]);
export type EvidenceCoverageV2Provenance = z.infer<typeof EvidenceCoverageV2ProvenanceSchema>;
export type EvidenceCoverageV2ProvenanceKind = EvidenceCoverageV2Provenance["kind"];

const TaskIntentFactSchema = z.strictObject({
  targetFailureIdentified: z.boolean(),
  desiredOutcomeIdentified: z.boolean(),
  scopeIdentified: z.boolean(),
  rootCauseRequested: z.boolean(),
  conflict: z.boolean(),
  provenanceIds: ProvenanceIdsSchema,
});

const ObservedFailureFactSchema = z.strictObject({
  failures: FailureCoverageRecordsSchema,
  provenanceIds: ProvenanceIdsSchema,
});

const FailureLocusFactSchema = z.strictObject({
  failures: FailureCoverageRecordsSchema,
  locations: DescriptionsSchema,
  provenanceIds: ProvenanceIdsSchema,
});

const CausalChainFactSchema = z.strictObject({
  failures: FailureCoverageRecordsSchema,
  supportedLinkCount: z.number().int().min(0).max(1_024),
  provenanceIds: ProvenanceIdsSchema,
});

const EvidenceCompletenessFactSchema = z.strictObject({
  criticalOmissions: DescriptionsSchema,
  noncriticalOmissions: DescriptionsSchema,
  conflict: z.boolean(),
  provenanceIds: ProvenanceIdsSchema,
});

const EvidenceConsistencyFactSchema = z.strictObject({
  conflicts: z.array(z.strictObject({
    description: EvidenceCoverageV2DescriptionSchema,
    critical: z.boolean(),
    state: z.enum(["confirmed", "possible", "resolved"]),
  })).max(EVIDENCE_COVERAGE_V2_LIMITS.maxDescriptionsPerFact),
  provenanceIds: ProvenanceIdsSchema,
});

const RunIdentityFactSchema = z.strictObject({
  provider: IdentifierSchema,
  repository: EvidenceCoverageV2DescriptionSchema.nullable(),
  ref: EvidenceCoverageV2DescriptionSchema.nullable(),
  sha: EvidenceCoverageV2DescriptionSchema.nullable(),
  workflow: EvidenceCoverageV2DescriptionSchema.nullable(),
  runId: EvidenceCoverageV2DescriptionSchema.nullable(),
  attempt: EvidenceCoverageV2DescriptionSchema.nullable(),
  job: EvidenceCoverageV2DescriptionSchema.nullable(),
  capturedAt: EvidenceCoverageV2DescriptionSchema.nullable(),
}).nullable();

const RunRelevanceFactSchema = z.strictObject({
  runIdentity: RunIdentityFactSchema,
  failureSetBound: z.boolean(),
  revisionStatus: EvidenceCoverageV2SourceRevisionStatusSchema,
  provenanceIds: ProvenanceIdsSchema,
});

const EventSequenceFactSchema = z.strictObject({
  failures: FailureCoverageRecordsSchema,
  orderedEventCount: z.number().int().min(0).max(1_000_000),
  provenanceIds: ProvenanceIdsSchema,
});

const PrimaryFailurePointFactSchema = z.strictObject({
  failures: FailureCoverageRecordsSchema,
  derivedEvidenceIds: z.array(EvidenceIdSchema)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxCitationsPerParameter)
    .refine((ids) => new Set(ids).size === ids.length, "Derived evidence IDs must be unique."),
  provenanceIds: ProvenanceIdsSchema,
});

const DependencyContextFactSchema = z.strictObject({
  availability: EvidenceCoverageV2DependencyAvailabilitySchema.nullable(),
  provenanceIds: ProvenanceIdsSchema,
});

const SharedFactsShape = {
  taskIntent: TaskIntentFactSchema,
  observedFailure: ObservedFailureFactSchema,
  failureLocus: FailureLocusFactSchema,
  causalChain: CausalChainFactSchema,
  evidenceCompleteness: EvidenceCompletenessFactSchema,
  evidenceConsistency: EvidenceConsistencyFactSchema,
  runRelevance: RunRelevanceFactSchema,
  eventSequence: EventSequenceFactSchema,
};

export const CiFailureVerifiedFactsSchema = z.strictObject({
  workflow: z.literal("ci-failure"),
  ...SharedFactsShape,
});

export const BugFixVerifiedFactsSchema = z.strictObject({
  workflow: z.literal("bug-fix"),
  ...SharedFactsShape,
  primaryFailurePoint: PrimaryFailurePointFactSchema,
  dependencyContext: DependencyContextFactSchema,
});

export const EvidenceCoverageV2VerifiedFactsSchema = z.discriminatedUnion("workflow", [
  CiFailureVerifiedFactsSchema,
  BugFixVerifiedFactsSchema,
]);
export type EvidenceCoverageV2VerifiedFacts = z.infer<typeof EvidenceCoverageV2VerifiedFactsSchema>;

export const NormalizedEvidenceCoverageV2AssessmentSchema = z.strictObject({
  method: z.literal("evidence-coverage-facts-v2"),
  schemaVersion: z.literal(2),
  workflow: EvidenceCoverageV2WorkflowSchema,
  identity: EvidenceCoverageV2IdentitySchema,
  integrity: EvidenceCoverageV2IntegritySchema,
  evidenceSet: EvidenceCoverageV2EvidenceSetBindingSchema,
  provenance: z.array(EvidenceCoverageV2ProvenanceSchema)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxProvenance)
    .refine((items) => new Set(items.map(({ id }) => id)).size === items.length,
      "Each provenance item must have a unique ID."),
  facts: EvidenceCoverageV2VerifiedFactsSchema,
}).superRefine((assessment, context) => {
  if (assessment.workflow !== assessment.facts.workflow) {
    context.addIssue({
      code: "custom",
      path: ["facts", "workflow"],
      message: "Verified facts must belong to the selected workflow.",
    });
  }
  const provenance = new Map(assessment.provenance.map((item) => [item.id, item]));
  const facts = Object.entries(assessment.facts)
    .filter((entry): entry is [string, { provenanceIds: string[] }] =>
      typeof entry[1] === "object" && entry[1] !== null && "provenanceIds" in entry[1]);
  for (const [factName, fact] of facts) {
    fact.provenanceIds.forEach((id, index) => {
      if (!provenance.has(id)) {
        context.addIssue({
          code: "custom",
          path: ["facts", factName, "provenanceIds", index],
          message: `Fact provenance "${id}" is not present in the verified provenance envelope.`,
        });
      }
    });
  }
  const request = assessment.provenance.find((item) => item.kind === "request-classification");
  const expectedOutcome = assessment.workflow === "ci-failure" ? "ci-diagnosis" : "bug-fix";
  if (request === undefined || request.requestedOutcome !== expectedOutcome
    || !assessment.facts.taskIntent.provenanceIds.includes(request.id)) {
    context.addIssue({
      code: "custom",
      path: ["facts", "taskIntent", "provenanceIds"],
      message: "Task intent must cite the request/classification fact for the selected workflow.",
    });
  }
  if (assessment.facts.workflow === "bug-fix") {
    const occurrenceIds = new Set(assessment.provenance.flatMap((item) =>
      item.kind === "visible-evidence" || item.kind === "verified-retrieval"
        ? [item.occurrence.evidenceId] : []));
    assessment.facts.primaryFailurePoint.derivedEvidenceIds.forEach((id, index) => {
      if (!occurrenceIds.has(id)) {
        context.addIssue({
          code: "custom",
          path: ["facts", "primaryFailurePoint", "derivedEvidenceIds", index],
          message: "Primary failure-point derivation must cite a verified diagnostic occurrence.",
        });
      }
    });
  }
});
export type NormalizedEvidenceCoverageV2Assessment =
  z.infer<typeof NormalizedEvidenceCoverageV2AssessmentSchema>;

export const EvidenceCoverageV2ParameterAssessmentSchema = z.strictObject({
  id: EvidenceCoverageV2ParameterIdSchema,
  status: EvidenceCoverageV2StatusSchema,
  supportingProvenanceIds: ProvenanceIdsSchema,
  supportingEvidenceIds: z.array(EvidenceIdSchema)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxCitationsPerParameter)
    .refine((ids) => new Set(ids).size === ids.length, "Supporting evidence IDs must be unique."),
  finding: EvidenceCoverageV2DescriptionSchema,
  nextAction: EvidenceCoverageV2DescriptionSchema.nullable(),
});
export type EvidenceCoverageV2ParameterAssessment =
  z.infer<typeof EvidenceCoverageV2ParameterAssessmentSchema>;

export const EvidenceCoverageV2ParameterResultSchema = z.strictObject({
  ...EvidenceCoverageV2ParameterAssessmentSchema.shape,
  label: EvidenceCoverageV2DescriptionSchema,
  definition: EvidenceCoverageV2DescriptionSchema,
  baseWeight: z.number().int().positive().max(100),
  normalizedWeight: z.number().min(0).max(100),
  earnedPoints: z.number().min(0).max(100),
  conflict: z.boolean(),
});
export type EvidenceCoverageV2ParameterResult =
  z.infer<typeof EvidenceCoverageV2ParameterResultSchema>;

export const EvidenceCoverageV2GateFailureSchema = z.strictObject({
  id: IdentifierSchema,
  label: EvidenceCoverageV2DescriptionSchema,
  finding: EvidenceCoverageV2DescriptionSchema,
  nextAction: EvidenceCoverageV2DescriptionSchema,
});
export type EvidenceCoverageV2GateFailure = z.infer<typeof EvidenceCoverageV2GateFailureSchema>;

export const EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE =
  "Evidence Coverage v2 is authoritative for pipeline evidence gating. Protected-evidence integrity remains a separate non-overridable requirement." as const;

export const EvidenceCoverageV2UnavailableReasonSchema = z.enum([
  "optimizer-assessment-missing",
  "optimizer-assessment-stale-identity",
  "optimizer-assessment-malformed",
  "optimizer-citation-unknown",
  "optimizer-adapter-unsupported",
  "optimizer-execution-failed",
  "optimizer-timeout",
  "optimizer-cancelled",
]);
export type EvidenceCoverageV2UnavailableReason =
  z.infer<typeof EvidenceCoverageV2UnavailableReasonSchema>;

export const EvidenceCoverageV2UnavailableSchema = z.strictObject({
  method: z.literal("evidence-coverage-v2"),
  schemaVersion: z.literal(2),
  status: z.literal("unavailable"),
  reason: EvidenceCoverageV2UnavailableReasonSchema,
  authority: z.literal(EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE),
});
export type EvidenceCoverageV2Unavailable = z.infer<typeof EvidenceCoverageV2UnavailableSchema>;

export const EvidenceCoverageV2BindingOccurrenceSchema =
  EvidenceCoverageV2EvidenceOccurrenceSchema.extend({
    visible: z.boolean(),
    retrievalHandle: RetrievalHandleSchema,
  });
export type EvidenceCoverageV2BindingOccurrence =
  z.infer<typeof EvidenceCoverageV2BindingOccurrenceSchema>;

export interface EvidenceCoverageV2BindingContext {
  readonly identity: EvidenceCoverageV2Identity;
  readonly evidenceSet: EvidenceCoverageV2EvidenceSetBinding;
  readonly request: z.infer<typeof EvidenceCoverageV2RequestProvenanceSchema>;
  readonly evidenceOccurrences: readonly EvidenceCoverageV2BindingOccurrence[];
}
