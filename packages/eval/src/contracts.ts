import { z } from "zod";
import {
  HashSchema, IdentifierSchema, EvidenceGateSchema, ModelUsageSchema, ReadinessSchema,
  PreparedSufficiencyV2ResultSchema, READ_ONLY_SYSTEM_MESSAGE, RetrievalHandleSchema, SourceRangeSchema,
  TokenCountSchema, TokenChangeSchema, hashText,
} from "@context-overflow/core";

export const EVAL_LIMITS = Object.freeze({ maxCalls: 24, maxRepeats: 3, maxResponseBytes: 64 * 1024, maxPreviewUnits: 4096 });
const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Ratio = z.number().min(0).max(1);
export const SideSchema = z.enum(["original", "prepared"]);
export const ModelSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/)
  .refine((model) => model.toLowerCase() !== "auto", "Select one concrete coding model; the evidence gate never switches it.");

export const EvaluationSettingsSchema = z.strictObject({
  provider: z.literal("copilot-sdk-1.0.13-protocol-3"),
  isolation: z.literal("fresh-empty-tool-denied-session-per-attempt"),
  systemInstructionHash: HashSchema,
  usageSource: z.literal("assistant.usage-by-matching-apiCallId-identical-event-dedup"),
  providerInferenceTiming: z.literal("unavailable-sdk-reports-api-call-duration-not-inference-only"),
  temperature: z.literal("provider-controlled-not-configurable"),
  seed: z.literal("unavailable-not-configurable"),
  providerRetries: z.literal("provider-controlled-not-observable"),
  applicationRetries: z.literal(0),
  timeoutMs: z.number().int().min(1000).max(300_000),
  maxResponseBytes: z.literal(65_536),
});
export type EvaluationSettings = z.infer<typeof EvaluationSettingsSchema>;

export function evaluationSettings(timeoutMs: number): EvaluationSettings {
  return EvaluationSettingsSchema.parse({
    provider: "copilot-sdk-1.0.13-protocol-3",
    isolation: "fresh-empty-tool-denied-session-per-attempt",
    systemInstructionHash: hashText(READ_ONLY_SYSTEM_MESSAGE),
    usageSource: "assistant.usage-by-matching-apiCallId-identical-event-dedup",
    providerInferenceTiming: "unavailable-sdk-reports-api-call-duration-not-inference-only",
    temperature: "provider-controlled-not-configurable", seed: "unavailable-not-configurable",
    providerRetries: "provider-controlled-not-observable", applicationRetries: 0,
    timeoutMs, maxResponseBytes: EVAL_LIMITS.maxResponseBytes,
  });
}

export const EvaluationOptionsSchema = z.strictObject({
  mode: z.enum(["offline", "live", "simulated-test"]).default("offline"),
  model: ModelSchema.nullable().default(null),
  repeatCount: z.number().int().min(1).max(EVAL_LIMITS.maxRepeats).default(1),
  fixtureIds: z.array(IdentifierSchema).min(1).max(16).refine((ids) => new Set(ids).size === ids.length).optional(),
  timeoutMs: z.number().int().min(1000).max(300_000).default(120_000),
  maxCalls: z.number().int().min(1).max(EVAL_LIMITS.maxCalls).nullable().default(null),
  consent: HashSchema.optional(),
});
export type EvaluationOptions = z.infer<typeof EvaluationOptionsSchema>;

export const PayloadSchema = z.strictObject({
  handle: RetrievalHandleSchema, hash: HashSchema, utf8Bytes: Count, contextTokens: TokenCountSchema,
});
export const EvidenceAssertionSchema = z.strictObject({
  sourceId: IdentifierSchema, range: SourceRangeSchema, hash: HashSchema,
  found: z.boolean(), provenance: z.boolean(), requiredVisible: z.boolean(), visible: z.boolean(),
});
export const GateSchema = z.strictObject({
  status: z.enum(["passed", "failed"]),
  integrity: z.enum(["validated", "rejected-as-expected", "unexpected-acceptance"]),
  expectedEvidence: Count, retainedEvidence: Count, evidenceRecall: Ratio.nullable(),
  expectedVisibleEvidence: Count, retainedVisibleEvidence: Count,
  provenanceChecked: Count, provenanceExact: Count,
  sourceBytes: Count, reconstructedBytes: Count,
  omissionCount: Count, exactOmissions: Count,
  reductionFraction: z.number().max(1), minimumReduction: Ratio.nullable(),
  assertions: z.array(EvidenceAssertionSchema),
  failures: z.array(z.string().min(1)),
});
export type Gate = z.infer<typeof GateSchema>;

export const FixtureReportSchema = z.strictObject({
  id: IdentifierSchema, version: z.string(), family: z.string(),
  dataKind: z.literal("independently-authored-synthetic"),
  fixtureHash: HashSchema, oracleHash: HashSchema, questionHash: HashSchema,
  sources: z.array(z.strictObject({ id: IdentifierSchema, hash: HashSchema, utf8Bytes: Count })),
  caseHandle: RetrievalHandleSchema,
  original: PayloadSchema, prepared: PayloadSchema, tokenChange: TokenChangeSchema,
  readiness: ReadinessSchema, evidenceGate: EvidenceGateSchema,
  sufficiencyV2: PreparedSufficiencyV2ResultSchema.nullable().default(null), gate: GateSchema,
  liveEligible: z.boolean(),
});
export type FixtureReport = z.infer<typeof FixtureReportSchema>;

export const RubricScoreSchema = z.strictObject({
  version: z.literal("structured-causal-evidence-v1"),
  rootCauseCorrect: z.boolean(),
  causalCitationRecall: Ratio,
  validCitations: Count, invalidCitations: Count,
  noHallucinatedClaims: z.boolean(), missingEvidenceHandled: z.boolean(),
  total: z.number().min(0).max(8), maximum: z.literal(8),
});
export type RubricScore = z.infer<typeof RubricScoreSchema>;

export const UsageSchema = z.discriminatedUnion("status", [
  z.strictObject({
    ...ModelUsageSchema.options[0].shape,
    cacheReadTokens: Count.nullable(), cacheWriteTokens: Count.nullable(),
    reason: z.null(),
  }),
  z.strictObject({
    ...ModelUsageSchema.options[1].shape,
    inputTokens: z.null(), outputTokens: z.null(), cacheReadTokens: z.null(), cacheWriteTokens: z.null(),
  }),
]);
export type Usage = z.infer<typeof UsageSchema>;

export function unavailableUsage(reason: string): Usage {
  return { status: "unavailable", inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reason };
}

export const AttemptSchema = z.strictObject({
  order: Count.min(1), pair: Count.min(1), repetition: Count.min(1), fixtureId: IdentifierSchema, side: SideSchema,
  payloadHash: HashSchema, configuredModel: ModelSchema.nullable(), effectiveModel: ModelSchema.nullable(),
  outcome: z.enum(["skipped", "unavailable", "succeeded", "failed", "cancelled", "interrupted"]),
  origin: z.enum(["this-invocation", "prior-local-attempt"]),
  reason: z.string().nullable(),
  countedAgainstCap: z.boolean(), promptRequested: z.boolean(),
  endToEndMs: z.number().nonnegative().nullable(), providerInferenceMs: z.number().nonnegative().nullable(),
  usage: UsageSchema,
  response: z.strictObject({
    handle: RetrievalHandleSchema, hash: HashSchema, utf8Bytes: Count.max(EVAL_LIMITS.maxResponseBytes),
    encoding: z.literal("display-escaped-preview"),
    preview: z.string().max(EVAL_LIMITS.maxPreviewUnits * 6), previewTruncated: z.boolean(),
  }).nullable(),
  score: RubricScoreSchema.nullable(), scoreUnavailableReason: z.string().nullable(),
}).superRefine((attempt, context) => {
  const success = attempt.outcome === "succeeded";
  if (success && (!attempt.countedAgainstCap || !attempt.promptRequested || attempt.endToEndMs === null
    || attempt.response === null || attempt.effectiveModel === null || attempt.effectiveModel !== attempt.configuredModel)) {
    context.addIssue({ code: "custom", message: "A successful attempt requires one counted exact-model prompt and a complete timed response." });
  }
  if (!success && (attempt.score !== null || attempt.response !== null || attempt.usage.status === "measured"
    || attempt.providerInferenceMs !== null || attempt.effectiveModel !== null)) {
    context.addIssue({ code: "custom", message: "Unsuccessful/skipped attempts cannot claim a response, score, effective model or measured provider usage." });
  }
  if ((attempt.score === null) !== (attempt.scoreUnavailableReason !== null)) {
    context.addIssue({ code: "custom", message: "An absent score needs an explicit reason; a scored response must not claim unavailable scoring." });
  }
  if (!attempt.countedAgainstCap && (attempt.promptRequested || attempt.endToEndMs !== null || attempt.origin !== "this-invocation")) {
    context.addIssue({ code: "custom", message: "Unreserved attempts cannot claim a prompt, transport latency or prior live slot." });
  }
});
export type Attempt = z.infer<typeof AttemptSchema>;

export const LiveScopeSchema = z.strictObject({
  kind: z.literal("bundled-synthetic-evaluation-only"),
  executionKind: z.enum(["copilot-live", "simulated-test"]),
  fixtureSetFingerprint: HashSchema, outputBinding: HashSchema, protocolHash: HashSchema,
  selectedFixtures: z.array(IdentifierSchema), model: ModelSchema.nullable(), settings: EvaluationSettingsSchema,
  repeatCount: Count.min(1), maxCalls: Count.min(1).max(EVAL_LIMITS.maxCalls).nullable(),
  eligibleRequestCount: Count,
  payloads: z.array(z.strictObject({ fixtureId: IdentifierSchema, original: HashSchema, prepared: HashSchema, liveEligible: z.boolean() })),
});
export type LiveScope = z.infer<typeof LiveScopeSchema>;

export const AggregateSchema = z.strictObject({
  plannedAttempts: Count, countedAttempts: Count, successfulResponses: Count, scoredResponses: Count,
  newlyCountedAttempts: Count, promptRequests: Count, newlyRequestedPrompts: Count,
  failed: Count, unavailable: Count, cancelled: Count, interrupted: Count, skipped: Count, unscoredSuccessfulResponses: Count,
  plannedPairs: Count, scoredPairs: Count, regressions: Count,
  measuredRootCause: z.strictObject({
    originalCorrect: Count, preparedCorrect: Count, denominatorPerSide: Count,
  }).nullable(),
  noRegression: z.enum(["observed", "regression", "unavailable", "simulated-only"]),
  reason: z.string(),
});
export type Aggregate = z.infer<typeof AggregateSchema>;

export const PairedEvaluationReportSchema = z.strictObject({
  kind: z.literal("paired-context-evaluation"), schemaVersion: z.literal(1),
  mode: z.enum(["offline", "live", "simulated-test"]),
  fixtureVersion: z.string(), fixtureSetFingerprint: HashSchema,
  scope: LiveScopeSchema, consentFingerprint: HashSchema,
  rubric: z.strictObject({ version: z.literal("structured-causal-evidence-v1"), limitations: z.array(z.string()).min(1) }),
  counting: z.string(), latency: z.string(),
  fixtures: z.array(FixtureReportSchema).min(1).max(16), attempts: z.array(AttemptSchema).max(96), aggregate: AggregateSchema,
}).superRefine((report, context) => {
  if (report.attempts.length !== report.scope.selectedFixtures.length * report.scope.repeatCount * 2
    || report.attempts.some((attempt) => attempt.configuredModel !== report.scope.model)) {
    context.addIssue({ code: "custom", message: "Every planned side must retain the declared repeat count and same exact configured model." });
  }
  if (report.mode === "offline" && report.attempts.some((attempt) =>
    attempt.outcome !== "skipped" || attempt.countedAgainstCap || attempt.score !== null || attempt.response !== null)) {
    context.addIssue({ code: "custom", message: "Offline reports cannot contain model calls or scores." });
  }
  if (report.mode !== "live" && (report.aggregate.measuredRootCause !== null
    || report.attempts.some((attempt) => attempt.usage.status === "measured" || attempt.providerInferenceMs !== null))) {
    context.addIssue({ code: "custom", message: "Offline/test simulations are not actual provider usage or measured model quality." });
  }
  if ((report.mode === "simulated-test") !== (report.scope.executionKind === "simulated-test")) {
    context.addIssue({ code: "custom", message: "Simulation and live consent/results must remain distinct." });
  }
  if (report.aggregate.noRegression === "observed"
    && (report.mode !== "live" || report.aggregate.regressions !== 0 || report.scope.eligibleRequestCount === 0
      || report.aggregate.scoredPairs * 2 !== report.scope.eligibleRequestCount)) {
    context.addIssue({ code: "custom", message: "Observed no-regression requires every eligible real pair to be scored without regression." });
  }
});
export type PairedEvaluationReport = z.infer<typeof PairedEvaluationReportSchema>;

export class EvaluationError extends Error {
  override readonly name: string = "EvaluationError";
  readonly code: string;
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}
