import { z } from "zod";
import {
  ArtifactTypeSchema, ContextWarningSchema, EvidenceCoverageSchema, EvidencePrioritySchema,
  EvidenceSpanSchema, HashSchema, IdentifierSchema, INTAKE_LIMITS, IntakeRequestSchema, IntentSchema,
  EvidenceGateSchema, PREPARATION_LIMITS, ReductionOptionsSchema, RestorationChoiceSchema, RetrievalHandleSchema,
  SourceMappingSchema, SourceRangeSchema, TextSchema, TokenChangeSchema, TransformationRecordSchema,
} from "@context-overflow/core";
import {
  DecisionSchema, PageRequestSchema, ReviewBindingSchema, REVIEW_LIMITS, TextRequestSchema,
} from "@context-overflow/review";
import type { ReceiptSummary } from "@context-overflow/review";

export const PLUGIN_LIMITS = Object.freeze({
  maxConfigBytes: 32 * 1024,
  maxFrameBytes: 64 * 1024,
  maxRequestBytes: 32 * 1024,
  maxResponseBytes: 256 * 1024,
  maxProviderOutputBytes: 64 * 1024,
  operationTimeoutMs: 120_000,
});

const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const EmptySchema = z.strictObject({});
export const AnchorSchema = z.strictObject({ anchor: RetrievalHandleSchema });
export const BoundSchema = z.strictObject({ ...AnchorSchema.shape, binding: ReviewBindingSchema });
export const PrepareSchema = z.strictObject({
  sourceIds: z.array(IdentifierSchema).min(1).max(INTAKE_LIMITS.maxSources)
    .refine((ids) => new Set(ids).size === ids.length, "Select each source ID once."),
  request: IntakeRequestSchema.nullable().default(null),
  intent: IntentSchema.optional(),
  options: ReductionOptionsSchema.default({ neighborLines: 2 }),
});
export const InspectSchema = z.strictObject({
  ...BoundSchema.shape,
  request: PageRequestSchema.extend({
    offset: PageRequestSchema.shape.offset.default(0),
    limit: PageRequestSchema.shape.limit.default(REVIEW_LIMITS.defaultPageSize),
  }),
});
export const RetrieveSchema = z.strictObject({
  ...BoundSchema.shape,
  request: TextRequestSchema.extend({
    offset: TextRequestSchema.shape.offset.default(0),
    limit: TextRequestSchema.shape.limit.default(REVIEW_LIMITS.defaultTextSize),
  }),
  encoding: z.enum(["display-escaped", "base64"]).default("display-escaped"),
});
export const RestoreSchema = z.strictObject({ ...BoundSchema.shape, transformationId: IdentifierSchema });
export const HandoffSchema = z.strictObject({ ...BoundSchema.shape, decisionId: z.uuid() });

export const SourceStatusSchema = z.strictObject({
  sourceIds: z.array(IdentifierSchema).max(INTAKE_LIMITS.maxSources),
  contentToolsEnabled: z.boolean(),
  handoffConfigured: z.boolean(),
  storeSelection: z.literal("fixed-by-local-config"),
});

const V2ScoreProjectionSchema = z.strictObject({
  phase: z.literal("prepared"),
  profile: z.enum([
    "test-failure", "runtime-exception", "build-ci-failure", "operational-incident",
    "source-diff-review", "implementation-request", "explanation", "continue-work-handoff",
  ]),
  profileHash: HashSchema,
  rubricHash: HashSchema,
  scoringSpecHash: HashSchema,
  composite: z.strictObject({
    lowerPermille: z.number().int().min(0).max(1000),
    upperPermille: z.number().int().min(0).max(1000),
    percent: z.number().int().min(0).max(100),
    assessedWeightBps: z.number().int().min(0).max(10_000),
  }),
  effectivePercent: z.number().int().min(0).max(100).nullable(),
  effectiveVerdict: z.enum(["insufficient", "triage-only", "conditional", "actionable", "strong", "blocked", "quarantined"]),
});

const V2ReceiptProjectionSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("unavailable"),
    mode: z.literal("shadow"),
    enforcementAuthority: z.literal("v1"),
    reason: z.enum(["explicit-profile-required", "validated-reduction-required", "failed-integrity", "target-identity-required", "legacy-artifact"]),
  }),
  z.strictObject({
    status: z.literal("scored"),
    mode: z.literal("shadow"),
    enforcementAuthority: z.literal("v1"),
    report: V2ScoreProjectionSchema,
  }),
]);

export const ReceiptSchema = z.strictObject({
  kind: z.literal("context-overflow-receipt"),
  binding: ReviewBindingSchema,
  status: z.enum(["pending", "approved", "rejected"]),
  decision: DecisionSchema.nullable(),
  readiness: z.enum(["unvalidated", "ready", "needs-evidence", "blocked"]),
  gate: EvidenceGateSchema,
  sufficiencyV2: V2ReceiptProjectionSchema.default({
    status: "unavailable",
    mode: "shadow",
    enforcementAuthority: "v1",
    reason: "legacy-artifact",
  }),
  tokenChange: TokenChangeSchema,
  original: z.strictObject({ utf8Bytes: Count, utf16Units: Count }),
  prepared: z.strictObject({
    utf8Bytes: Count.max(PREPARATION_LIMITS.maxPreparedBytes),
    utf16Units: Count.max(PREPARATION_LIMITS.maxPreparedBytes),
  }),
  counts: z.strictObject({
    sources: Count, evidence: Count, visibleEvidence: Count, storedEvidence: Count,
    transformations: Count, warnings: Count, mappings: Count, retrieval: Count, restorations: Count,
  }),
  warningCounts: z.partialRecord(ContextWarningSchema.shape.code, Count),
  sources: z.array(z.strictObject({
    id: IdentifierSchema, type: ArtifactTypeSchema, hash: HashSchema, handle: RetrievalHandleSchema,
    utf8Bytes: Count.max(INTAKE_LIMITS.maxSourceBytes), utf16Units: Count.max(INTAKE_LIMITS.maxSourceBytes),
    evidenceCount: Count, omissionCount: Count,
  })).max(INTAKE_LIMITS.maxSources),
});

export function projectReceipt(receipt: ReceiptSummary): z.infer<typeof ReceiptSchema> {
  const projectScore = (report: Extract<ReceiptSummary["sufficiencyV2"], { status: "scored" }>["report"]) => ({
    phase: report.phase,
    profile: report.profile,
    profileHash: report.profileHash,
    rubricHash: report.rubricHash,
    scoringSpecHash: report.scoringSpecHash,
    composite: report.composite,
    effectivePercent: report.effectivePercent,
    effectiveVerdict: report.effectiveVerdict,
  });
  const sufficiencyV2 = receipt.sufficiencyV2.status === "unavailable"
    ? { status: "unavailable" as const, mode: "shadow" as const, enforcementAuthority: "v1" as const, reason: receipt.sufficiencyV2.reason }
    : {
      status: "scored" as const,
      mode: "shadow" as const,
      enforcementAuthority: "v1" as const,
      report: projectScore(receipt.sufficiencyV2.report),
    };
  return ReceiptSchema.parse({
    kind: "context-overflow-receipt", binding: receipt.binding, status: receipt.status, decision: receipt.decision,
    readiness: receipt.readiness.status, gate: receipt.gate, sufficiencyV2,
    tokenChange: receipt.tokenChange,
    original: receipt.original, prepared: receipt.prepared, counts: receipt.counts, warningCounts: receipt.warningCounts,
    sources: receipt.sources.map(({ id, type, hash, handle, utf8Bytes, utf16Units, evidenceCount, omissionCount }) =>
      ({ id, type, hash, handle, utf8Bytes, utf16Units, evidenceCount, omissionCount })),
  });
}

const span = EvidenceSpanSchema.shape;
const EvidenceRowSchema = z.strictObject({
  id: span.id, artifactId: span.artifactId, range: span.range, category: span.category,
  confidence: span.confidence, protectionReason: span.protectionReason, hash: span.hash,
  contentUtf16Length: Count, coverage: EvidenceCoverageSchema, ranking: EvidencePrioritySchema,
});
const RetrievalRowSchema = z.strictObject({
  handle: RetrievalHandleSchema, hash: HashSchema, byteLength: Count, sourceOccurrences: Count, evidenceOccurrences: Count,
});
const page = { binding: ReviewBindingSchema, offset: Count, total: Count, nextOffset: Count.nullable() };
export const PageSchema = z.discriminatedUnion("section", [
  z.strictObject({ ...page, section: z.literal("evidence"), items: z.array(EvidenceRowSchema).max(REVIEW_LIMITS.maxPageSize) }),
  z.strictObject({ ...page, section: z.literal("transformations"), items: z.array(TransformationRecordSchema).max(REVIEW_LIMITS.maxPageSize) }),
  z.strictObject({ ...page, section: z.literal("warnings"), items: z.array(ContextWarningSchema).max(REVIEW_LIMITS.maxPageSize) }),
  z.strictObject({ ...page, section: z.literal("mappings"), items: z.array(SourceMappingSchema).max(REVIEW_LIMITS.maxPageSize) }),
  z.strictObject({ ...page, section: z.literal("retrieval"), items: z.array(RetrievalRowSchema).max(REVIEW_LIMITS.maxPageSize) }),
  z.strictObject({ ...page, section: z.literal("restorations"), items: z.array(RestorationChoiceSchema).max(REVIEW_LIMITS.maxPageSize) }),
]);
export const RetrievalPageSchema = z.strictObject({
  binding: ReviewBindingSchema, view: TextRequestSchema.shape.view,
  encoding: RetrieveSchema.shape.encoding,
  content: TextSchema.max(REVIEW_LIMITS.maxTextSize * 6),
  range: SourceRangeSchema, totalUtf16: Count, totalUtf8: Count, hash: HashSchema, nextOffset: Count.nullable(),
});
export const OpenReviewSchema = z.strictObject({
  url: z.string().regex(/^http:\/\/127\.0\.0\.1:\d{1,5}$/),
  receipt: ReceiptSchema,
});
export const RevokedSchema = z.strictObject({ status: z.literal("invalidated"), anchor: RetrievalHandleSchema });
export const HandoffResultSchema = z.strictObject({
  kind: z.literal("approved-copilot-response"),
  caseHandle: RetrievalHandleSchema,
  approval: z.strictObject({ ...DecisionSchema.shape, binding: ReviewBindingSchema }),
  model: z.string().min(1).max(128),
  response: z.strictObject({
    encoding: z.literal("display-escaped"),
    text: TextSchema.max(PLUGIN_LIMITS.maxProviderOutputBytes * 6),
    hash: HashSchema, utf8Bytes: Count.max(PLUGIN_LIMITS.maxProviderOutputBytes),
  }),
});
