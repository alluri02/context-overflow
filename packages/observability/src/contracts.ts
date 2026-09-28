import { z } from "zod";
import {
  ContextAssessmentSchema, EVIDENCE_COVERAGE_V2_LIMITS, EvaluationOutcomeSchema, HashSchema,
  IdentifierSchema, RetrievalHandleSchema,
} from "@context-overflow/core";
import { PipelineReviewBindingSchema } from "@context-overflow/review";
import { AuditModelSelectionSchema } from "./model-selection.js";

export const AUDIT_LIMITS = Object.freeze({
  maxEventBytes: 128 * 1024,
  maxManifestBytes: 16 * 1024,
  maxStreamBytes: 16 * 1024 * 1024,
  maxRootBytes: 64 * 1024 * 1024,
  maxSessions: 128,
  maxStreamsPerSession: 32,
  maxEventsPerSession: 5_000,
  maxEvents: 50_000,
  maxDirectoryEntries: 512,
  maxIssues: 256,
  maxResponseBytes: 4 * 1024 * 1024,
});

const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Id = z.uuid();
const Timestamp = z.iso.datetime();
const Version = z.string().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/);
export const AuditModeSchema = z.enum(["interactive", "offline-eval", "live-eval", "simulated-test"]);
export const AuditFlowSchema = z.enum(["automatic-paste", "configured-review", "cli", "evaluation"]);
export const ReasonCodeSchema = z.enum([
  "evidence-gap", "conflicting-evidence", "truncated-input", "ambiguous-input",
  "integrity-failure", "awaiting-decision", "stale-review", "not-approved",
  "input-limit", "store-failure", "runtime-unavailable", "provider-unavailable",
  "provider-failure", "busy", "timeout", "cancelled", "invalid-contract", "unexpected-error",
]);
const Reasons = z.array(ReasonCodeSchema).max(ReasonCodeSchema.options.length)
  .refine((items) => new Set(items).size === items.length, "Reason codes must be unique.");

export const AuditManifestSchema = z.strictObject({
  kind: z.literal("context-overflow-session-audit"),
  schemaVersion: z.literal(1),
  auditSessionId: Id,
  startedAt: Timestamp,
  appVersion: Version,
  host: z.enum(["copilot", "agency-copilot", "standalone-cli", "unknown"]),
  platform: z.enum(["win32", "linux", "unknown"]),
  runMode: AuditModeSchema,
  instrumentedFlows: z.array(AuditFlowSchema).min(1).max(4)
    .refine((items) => new Set(items).size === items.length, "Instrumented flows must be unique."),
  capturePolicy: z.literal("local-metadata-v1"),
});
export type AuditManifest = z.infer<typeof AuditManifestSchema>;

export const DurationSchema = z.strictObject({
  milliseconds: z.number().finite().nonnegative().nullable(),
  unavailableReason: z.enum(["not-instrumented", "cross-process", "interrupted"]).nullable(),
}).refine((value) => (value.milliseconds === null) === (value.unavailableReason !== null),
  "Unknown duration requires a reason; measured duration must not have one.");

const TokenizerSchema = z.strictObject({
  name: z.literal("utf8-bytes-div-4"),
  version: z.literal("1"),
  method: z.literal("estimate"),
});
const Trigger = z.enum(["initial", "evidence-added", "omission-restored", "reprepared"]);
const FindingDetailSchema = z.string().min(1).max(256).refine((value) => value.isWellFormed(), {
  message: "Finding detail must contain valid Unicode scalar values.",
});
const ContextAssessmentFindingSchema = z.strictObject({
  findingId: ContextAssessmentSchema.shape.missingOrIncompleteEvidence.element.shape.findingId,
  detectorId: ContextAssessmentSchema.shape.missingOrIncompleteEvidence.element.shape.detectorId,
  requirement: ContextAssessmentSchema.shape.missingOrIncompleteEvidence.element.shape.requirement,
  status: ContextAssessmentSchema.shape.missingOrIncompleteEvidence.element.shape.status,
  description: FindingDetailSchema,
  suggestedNextEvidence: z.array(FindingDetailSchema).max(2),
  detailsTruncated: z.boolean(),
});
const ContextAssessmentSignalSchema = ContextAssessmentSchema.shape.signals.element.extend({
  outcome: EvaluationOutcomeSchema,
});
export const AuditContextAssessmentSchema = z.strictObject({
  schemaVersion: ContextAssessmentSchema.shape.schemaVersion,
  classification: ContextAssessmentSchema.shape.classification,
  intentConfidence: ContextAssessmentSchema.shape.intentConfidence,
  reason: FindingDetailSchema,
  reasonTruncated: z.boolean(),
  tokens: ContextAssessmentSchema.shape.tokens,
  signals: z.array(ContextAssessmentSignalSchema).length(7),
  missingOrIncompleteEvidence: z.array(ContextAssessmentFindingSchema).max(128),
}).superRefine((assessment, context) => {
  if (new Set(assessment.signals.map(({ id }) => id)).size !== assessment.signals.length) {
    context.addIssue({ code: "custom", path: ["signals"], message: "Context assessment signal IDs must be unique." });
  }
  if (assessment.signals.some((signal) => signal.hit !== (signal.outcome === "detected"))) {
    context.addIssue({ code: "custom", path: ["signals"], message: "Context assessment hits must agree with their outcomes." });
  }
  if (assessment.tokens.reduced !== Math.max(0, assessment.tokens.original - assessment.tokens.final)) {
    context.addIssue({ code: "custom", path: ["tokens", "reduced"], message: "Reduced tokens must match the canonical context assessment." });
  }
});

const CoverageStatusSchema = z.enum(["satisfied", "partial", "absent", "conflicting", "not-applicable"]);
const CoverageVerdictSchema = z.enum(["invalid", "insufficient", "partial", "sufficient"]);
const CoverageActionSchema = z.enum(["block", "caution", "proceed"]);
const CoverageWorkflowSchema = z.enum(["ci-failure", "bug-fix"]);
const CoverageExitCodeSchema = z.union([z.literal(0), z.literal(2), z.literal(3)]);

function expectedCoverageAction(verdict: z.infer<typeof CoverageVerdictSchema>) {
  return verdict === "sufficient" ? "proceed" : verdict === "partial" ? "caution" : "block";
}

/**
 * Evidence Coverage v2 as an audit fact. Only identifiers, statuses, weights and digests are
 * recorded: the report's findings and next actions quote the user's own evidence, which the
 * local-metadata capture policy keeps out of the audit.
 */
export const AuditEvidenceCoverageSchema = z.strictObject({
  method: z.literal("evidence-coverage-v2"),
  schemaVersion: z.literal(2),
  status: z.enum(["available", "invalid"]),
  workflow: CoverageWorkflowSchema,
  integrity: z.enum(["validated", "failed"]),
  coverage: z.number().min(0).max(100).nullable(),
  verdict: CoverageVerdictSchema,
  action: CoverageActionSchema,
  proposedExitCode: CoverageExitCodeSchema,
  hasConflicts: z.boolean(),
  thresholds: z.strictObject({
    sufficient: z.number().int().min(1).max(100),
    partial: z.number().int().min(0).max(99),
  }),
  evidenceSet: z.strictObject({
    totalOccurrenceCount: Count.max(65_536),
    evaluatedOccurrenceCount: Count.max(65_536),
    truncated: z.boolean(),
  }),
  parameters: z.array(z.strictObject({
    id: IdentifierSchema,
    status: CoverageStatusSchema,
    baseWeight: z.number().int().positive().max(100),
    normalizedWeight: z.number().min(0).max(100),
    earnedPoints: z.number().min(0).max(100),
    conflict: z.boolean(),
  })).max(EVIDENCE_COVERAGE_V2_LIMITS.maxParameters)
    .refine((items) => new Set(items.map(({ id }) => id)).size === items.length,
      "Evidence coverage parameter IDs must be unique."),
  failedGateIds: z.array(IdentifierSchema).max(EVIDENCE_COVERAGE_V2_LIMITS.maxGateFailures)
    .refine((items) => new Set(items).size === items.length, "Failed gate IDs must be unique."),
  gate: z.strictObject({
    requestedAction: z.enum(["read", "write"]),
    decision: z.enum(["proceed", "gather-more-evidence"]),
    enforcement: z.enum(["advisory", "caution", "blocking"]),
    exitCode: CoverageExitCodeSchema,
  }),
  assessmentDigest: HashSchema,
  reportDigest: HashSchema,
}).superRefine((coverage, context) => {
  const invalid = coverage.status === "invalid";
  if (invalid !== (coverage.verdict === "invalid") || invalid !== (coverage.coverage === null)) {
    context.addIssue({ code: "custom", message: "An invalid Evidence Coverage report has no score and an invalid verdict." });
  }
  if (invalid && (coverage.integrity !== "failed" || coverage.parameters.length > 0
    || coverage.failedGateIds.length > 0 || coverage.hasConflicts || coverage.proposedExitCode !== 3)) {
    context.addIssue({ code: "custom", message: "An invalid Evidence Coverage report scores no parameters." });
  }
  if (coverage.action !== expectedCoverageAction(coverage.verdict)) {
    context.addIssue({ code: "custom", path: ["action"], message: "The Evidence Coverage action must follow its verdict." });
  }
  const expectedExitCode = coverage.verdict === "invalid" ? 3 : coverage.verdict === "insufficient" ? 2 : 0;
  if (coverage.proposedExitCode !== expectedExitCode) {
    context.addIssue({ code: "custom", path: ["proposedExitCode"], message: "The proposed exit code must follow the Evidence Coverage verdict." });
  }
  if (coverage.thresholds.partial >= coverage.thresholds.sufficient) {
    context.addIssue({ code: "custom", path: ["thresholds"], message: "The partial threshold must stay below the sufficient threshold." });
  }
  if (coverage.evidenceSet.evaluatedOccurrenceCount > coverage.evidenceSet.totalOccurrenceCount
    || (!coverage.evidenceSet.truncated
      && coverage.evidenceSet.evaluatedOccurrenceCount !== coverage.evidenceSet.totalOccurrenceCount)) {
    context.addIssue({ code: "custom", path: ["evidenceSet"], message: "A complete evidence-set evaluation must account for every occurrence." });
  }
  if (coverage.failedGateIds.length > 0 && coverage.verdict !== "insufficient") {
    context.addIssue({ code: "custom", path: ["failedGateIds"], message: "A failed mandatory gate cannot report a passing verdict." });
  }
  const blocking = coverage.gate.requestedAction === "write"
    && (coverage.verdict === "insufficient" || coverage.verdict === "invalid");
  const expectedEnforcement = coverage.gate.requestedAction === "read" || coverage.verdict === "sufficient"
    ? "advisory"
    : coverage.verdict === "partial" ? "caution" : "blocking";
  if (coverage.gate.decision !== (blocking ? "gather-more-evidence" : "proceed")
    || coverage.gate.enforcement !== expectedEnforcement
    || coverage.gate.exitCode !== (blocking ? coverage.proposedExitCode : 0)) {
    context.addIssue({ code: "custom", path: ["gate"], message: "The recorded Evidence Coverage gate must match its bound report." });
  }
});
export type AuditEvidenceCoverage = z.infer<typeof AuditEvidenceCoverageSchema>;

export const AuditEvidenceCoverageGateFactSchema = z.strictObject({
  workflow: CoverageWorkflowSchema,
  coverage: z.number().min(0).max(100).nullable(),
  verdict: CoverageVerdictSchema,
  action: CoverageActionSchema,
  reportDigest: HashSchema,
}).superRefine((fact, context) => {
  if ((fact.coverage === null) !== (fact.verdict === "invalid")) {
    context.addIssue({ code: "custom", message: "Only an invalid Evidence Coverage report has no score." });
  }
  if (fact.action !== expectedCoverageAction(fact.verdict)) {
    context.addIssue({ code: "custom", path: ["action"], message: "The Evidence Coverage action must follow its verdict." });
  }
});
export type AuditEvidenceCoverageGateFact = z.infer<typeof AuditEvidenceCoverageGateFactSchema>;

export const PreparationSnapshotSchema = z.strictObject({
  preparationId: Id,
  revision: Count.min(1),
  previousPreparationId: Id.nullable(),
  trigger: Trigger,
  caseHandle: RetrievalHandleSchema,
  sourceCount: Count.max(32),
  contextAssessment: AuditContextAssessmentSchema,
  evidenceCoverage: AuditEvidenceCoverageSchema.nullable().default(null),
  pipeline: z.strictObject({
    assessmentDigest: HashSchema,
    projectionDigest: HashSchema,
    projectionKind: z.enum(["automatic-conversation", "configured-handoff", "manual"]),
    classifierVersion: Version,
    analysisVersion: Version,
    reductionPolicyVersion: Version,
  }),
}).superRefine((value, context) => {
  const validLineage = value.trigger === "initial"
    ? value.previousPreparationId === null && value.revision === 1
    : value.previousPreparationId !== null && value.previousPreparationId !== value.preparationId && value.revision > 1;
  if (!validLineage) {
    context.addIssue({ code: "custom", message: "Initial and revised preparations must retain their lineage." });
  }
});
export type PreparationSnapshot = z.infer<typeof PreparationSnapshotSchema>;

const envelope = {
  schemaVersion: z.literal(1),
  eventId: Id,
  auditSessionId: Id,
  producerInstanceId: Id,
  producer: z.enum(["extension", "plugin-runtime", "preview-server", "cli", "eval-runner"]),
  sequence: Count.min(1),
  occurredAt: Timestamp,
  recordedAt: Timestamp,
  workflowId: Id.nullable(),
  operationId: Id.nullable(),
  causedByEventId: Id.nullable(),
};
function event<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({ ...envelope, eventType: z.literal(type), payload });
}

export const AuditEventSchema = z.discriminatedUnion("eventType", [
  event("producer.started", z.strictObject({ appVersion: Version })),
  event("producer.stopped", z.strictObject({ reason: z.enum(["normal", "plugin-disabled", "process-stopping"]) })),
  event("session.started", z.strictObject({})),
  event("session.ended", z.strictObject({ reason: z.enum(["host-closed", "plugin-disabled"]) })),
  event("preparation.started", z.strictObject({ preparationId: Id, previousPreparationId: Id.nullable(), trigger: Trigger })),
  event("preparation.completed", z.strictObject({ snapshot: PreparationSnapshotSchema, duration: DurationSchema })),
  event("operation.failed", z.strictObject({
    operation: z.enum(["bootstrap", "prepare", "present", "decide", "update-evidence", "restore", "retrieve", "gate"]),
    preparationId: Id.nullable(), reasonCode: ReasonCodeSchema, duration: DurationSchema,
  })),
  event("suggestion.presented", z.strictObject({
    suggestionId: Id, preparationId: Id,
    surface: z.enum(["automatic-canvas", "configured-canvas", "browser-preview"]),
    reviewedBinding: PipelineReviewBindingSchema,
  })),
  event("suggestion.decided", z.strictObject({
    suggestionId: Id, preparationId: Id, decisionId: Id,
    choice: z.enum(["accepted", "rejected", "cancelled"]),
    acceptanceKind: z.enum(["automatic-go-ahead", "journal-approval"]).nullable(),
    nativeDecisionId: Id.nullable(), reviewedBinding: PipelineReviewBindingSchema,
  })),
  event("suggestion.invalidated", z.strictObject({
    suggestionId: Id,
    reason: z.enum(["evidence-changed", "reprepared", "review-reopened", "revoked", "replaced", "validation-failed"]),
  })),
  event("evidence.updated", z.strictObject({
    previousPreparationId: Id, newPreparationId: Id,
    change: z.enum(["sources-added", "omission-restored", "reprepared"]),
    addedSourceCount: Count.max(32), restoredOmissionCount: Count.max(4_096),
  })),
  event("model-selection.assessed", z.strictObject({
    preparationId: Id,
    adviceId: Id,
    selection: AuditModelSelectionSchema,
  })),
  event("model-selection.decided", z.strictObject({
    preparationId: Id,
    adviceId: Id,
    choice: z.enum(["accept", "reject"]),
    decision: z.enum(["accepted", "rejected", "unconfirmed", "unavailable"]),
    observedCurrentModelId: z.string().min(1).max(256).nullable(),
  })),
  event("gate.evaluated", z.strictObject({
    preparationId: Id.nullable(),
    policy: z.enum(["automatic-write-gate", "configured-write-gate", "cli-evidence-gate", "isolated-handoff"]),
    requestedAction: z.enum(["read", "write"]),
    effectivePermission: z.enum(["allow", "caution", "deny"]),
    authorizationKind: z.enum(["none", "automatic-go-ahead", "journal-approval", "cli-override"]),
    reasonCodes: Reasons,
    evidenceCoverage: AuditEvidenceCoverageGateFactSchema.nullable().default(null),
  })),
  event("submission.started", z.strictObject({
    attemptId: Id, suggestionId: Id, preparationId: Id, decisionId: Id,
    authorizedBinding: PipelineReviewBindingSchema,
    destination: z.enum(["current-session", "isolated-session"]),
    emittedPayloadDigest: HashSchema,
    emittedPayloadTokens: z.strictObject({ count: Count, tokenizer: TokenizerSchema }),
  })),
  event("submission.finished", z.strictObject({
    attemptId: Id, outcome: z.enum(["completed", "failed", "cancelled"]),
    deliveryState: z.enum(["submitted", "not-submitted", "unknown"]),
    reasonCode: ReasonCodeSchema.nullable(), duration: DurationSchema,
  })),
  event("audit.gap", z.strictObject({
    reason: z.enum(["write-failed", "quota-reached", "invalid-event"]),
    lostEventCount: Count.nullable(),
  })),
]).superRefine((value, context) => {
  const lifecycle = value.eventType.startsWith("session.") || value.eventType.startsWith("producer.") || value.eventType === "audit.gap";
  if (!lifecycle && !(value.eventType === "operation.failed" && value.payload.operation === "bootstrap") && value.workflowId === null) {
    context.addIssue({ code: "custom", message: "Workflow events require a workflow identity." });
  }
  if ((value.eventType.startsWith("preparation.") || value.eventType.startsWith("submission.") || value.eventType === "operation.failed")
    && value.operationId === null) {
    context.addIssue({ code: "custom", message: "Operation boundaries require an operation identity." });
  }
  if (value.eventType === "preparation.started"
    && ((value.payload.trigger === "initial") !== (value.payload.previousPreparationId === null)
      || value.payload.previousPreparationId === value.payload.preparationId)) {
    context.addIssue({ code: "custom", message: "Revised preparation attempts require a distinct previous preparation." });
  }
  if (value.eventType === "suggestion.decided") {
    const choice = value.payload;
    if ((choice.choice === "accepted") !== (choice.acceptanceKind !== null)
      || (choice.acceptanceKind === "journal-approval") !== (choice.nativeDecisionId !== null)) {
      context.addIssue({ code: "custom", message: "Human choices must preserve their actual approval mechanism." });
    }
  }
  if (value.eventType === "submission.finished"
    && ((value.payload.outcome === "completed" && (value.payload.deliveryState !== "submitted" || value.payload.reasonCode !== null))
      || (value.payload.outcome !== "completed" && value.payload.reasonCode === null))) {
    context.addIssue({ code: "custom", message: "Submission outcomes require an honest delivery state and failure reason." });
  }
  if (value.eventType === "gate.evaluated" && value.payload.evidenceCoverage !== null) {
    const coverage = value.payload.evidenceCoverage;
    if (coverage.verdict !== "sufficient" && value.payload.effectivePermission === "allow") {
      context.addIssue({
        code: "custom",
        path: ["payload", "effectivePermission"],
        message: "A gate cannot report unrestricted permission while its Evidence Coverage verdict is not sufficient.",
      });
    }
    if (coverage.verdict !== "sufficient" && value.payload.effectivePermission !== "allow"
      && !value.payload.reasonCodes.includes("evidence-gap")) {
      context.addIssue({
        code: "custom",
        path: ["payload", "reasonCodes"],
        message: "A restricted gate carrying an unsatisfied Evidence Coverage verdict must record the evidence gap.",
      });
    }
  }
});

export type AuditEvent = z.infer<typeof AuditEventSchema>;
export type EventOf<T extends AuditEvent["eventType"]> = Extract<AuditEvent, { eventType: T }>;
export type AuditEventType = AuditEvent["eventType"];

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const time = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === value;
}, "Use an actual calendar date.");
const ClockMinute = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "Use a UTC time in HH:mm format.");
export const AuditFilterSchema = z.strictObject({
  mode: z.enum(["interactive", "offline-eval", "live-eval", "simulated-test", "all"]).default("interactive"),
  from: Day.optional(),
  to: Day.optional(),
  fromTime: ClockMinute.optional(),
  toTime: ClockMinute.optional(),
  asOf: Timestamp.optional(),
}).superRefine((value, context) => {
  if (value.fromTime !== undefined && value.from === undefined) {
    context.addIssue({ code: "custom", path: ["fromTime"], message: "Select a start date before selecting a start time." });
  }
  if (value.toTime !== undefined && value.to === undefined) {
    context.addIssue({ code: "custom", path: ["toTime"], message: "Select an end date before selecting an end time." });
  }
  const from = value.from === undefined ? null : `${value.from}T${value.fromTime ?? "00:00"}:00.000Z`;
  const to = value.to === undefined ? null : `${value.to}T${value.toTime ?? "23:59"}:59.999Z`;
  if (from !== null && to !== null && Date.parse(from) > Date.parse(to)) {
    context.addIssue({ code: "custom", path: ["from"], message: "The start date and time must not follow the end date and time." });
  }
});
export type AuditFilter = z.infer<typeof AuditFilterSchema>;

export class AuditError extends Error {
  override readonly name = "AuditError";
  readonly code: "audit-unavailable" | "unsafe-audit-path" | "audit-limit" | "invalid-audit" | "invalid-query" | "session-not-found";
  constructor(code: AuditError["code"], message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}
