import { z } from "zod";
import {
  ArtifactTypeSchema, ContextWarningSchema, EvidenceCoverageSchema, EvidencePrioritySchema,
  EvidenceSpanSchema, HashSchema, IdentifierSchema, INTAKE_LIMITS, IntakeRequestSchema, IntentSchema,
  EvidenceCoverageGateV2Schema, EvidenceGateSchema,
  PREPARATION_LIMITS, ReductionOptionsSchema, RestorationChoiceSchema, RetrievalHandleSchema,
  ScopedRangeRoleSchema, SourceMappingSchema, SourceRangeSchema, TextSchema, TokenChangeSchema, TransformationRecordSchema,
  DeveloperSignalMatrixSchema, MissingFactsReportSchema, ModelFitFactsSchema, ReductionFactsSchema,
  RepetitionCandidatesSchema, SourceMatchesReportSchema,
} from "@context-overflow/core";
import {
  DecisionSchema, EvidenceCoverageReceiptSchema, PageRequestSchema, PipelineFactsSummarySchema,
  PipelineReceiptProjectionSchema, ReviewBindingSchema, REVIEW_LIMITS, TextRequestSchema,
  projectPipelineSummary,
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
export const ScopedPrepareSchema = z.strictObject({
  sourceIds: z.array(IdentifierSchema).min(1).max(INTAKE_LIMITS.maxSources)
    .refine((ids) => new Set(ids).size === ids.length, "Select each source ID once."),
  request: IntakeRequestSchema.nullable().default(null),
  intent: IntentSchema.optional(),
  options: ReductionOptionsSchema.default({ neighborLines: 2 }),
  ranges: z.array(z.strictObject({
    sourceId: IdentifierSchema,
    start: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    end: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    role: ScopedRangeRoleSchema,
  })).min(1).max(PREPARATION_LIMITS.maxMappings),
}).superRefine((input, context) => {
  const selected = new Set(input.sourceIds);
  for (const [position, range] of input.ranges.entries()) {
    if (!selected.has(range.sourceId)) {
      context.addIssue({ code: "custom", path: ["ranges", position, "sourceId"], message: "Every scoped range must name a selected source ID." });
    }
    if (range.end <= range.start) {
      context.addIssue({ code: "custom", path: ["ranges", position], message: "Scoped ranges must be nonempty and end after start." });
    }
  }
  if (!input.ranges.some((range) => range.role === "selected")) {
    context.addIssue({ code: "custom", path: ["ranges"], message: "At least one selected range is required." });
  }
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

const ReceiptCommonShape = {
  kind: z.literal("context-overflow-receipt"),
  packageId: IdentifierSchema,
  binding: ReviewBindingSchema,
  status: z.enum(["pending", "approved", "rejected"]),
  decision: DecisionSchema.nullable(),
  readiness: z.enum(["unvalidated", "ready", "needs-evidence", "blocked"]),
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
};

const LegacyReceiptSchema = z.strictObject({
  schemaVersion: z.literal(1),
  ...ReceiptCommonShape,
  gate: EvidenceGateSchema,
  pipeline: z.never().optional(),
  evidenceCoverage: z.never().optional(),
});

const PipelineReceiptSchemaV2 = z.strictObject({
  schemaVersion: z.literal(2),
  ...ReceiptCommonShape,
  evidenceCoverage: EvidenceCoverageReceiptSchema,
  gate: EvidenceCoverageGateV2Schema,
  delivery: PipelineReceiptProjectionSchema.shape.delivery,
  pipeline: PipelineReceiptProjectionSchema,
}).superRefine((receipt, context) => {
  const coverage = receipt.evidenceCoverage;
  const proceeds = coverage.verdict === "sufficient" || coverage.verdict === "partial";
  if (receipt.gate.reportDigest !== coverage.reportDigest
    || receipt.gate.decision !== (proceeds ? "proceed" : "gather-more-evidence")
    || receipt.gate.exitCode !== coverage.proposedExitCode) {
    context.addIssue({
      code: "custom",
      path: ["gate"],
      message: "The public Evidence Coverage gate must match the top-level report.",
    });
  }
  if (!("schemaVersion" in receipt.binding) || receipt.binding.schemaVersion !== 3) {
    context.addIssue({
      code: "custom",
      path: ["binding"],
      message: "Pipeline receipt v2 requires a v3 review binding.",
    });
    return;
  }
  if (coverage.identity.caseHandle !== receipt.binding.caseHandle
    || coverage.identity.packageId !== receipt.packageId
    || coverage.identity.packageDigest !== receipt.binding.packageDigest
    || coverage.identity.payloadDigest !== receipt.binding.payloadDigest
    || coverage.identity.preparationRevision !== receipt.binding.casePreparation.revision
    || coverage.identity.preparationDigest !== receipt.binding.casePreparation.digest) {
    context.addIssue({
      code: "custom",
      path: ["evidenceCoverage", "identity"],
      message: "Evidence Coverage v2 must identify the exact enclosing receipt.",
    });
  }
});

export const ReceiptSchema = z.discriminatedUnion("schemaVersion", [
  LegacyReceiptSchema,
  PipelineReceiptSchemaV2,
]);

export const FactsSchema = z.strictObject({
  kind: z.literal("context-overflow-facts"),
  signals: DeveloperSignalMatrixSchema,
  sourceMatches: SourceMatchesReportSchema,
  repetitionCandidates: RepetitionCandidatesSchema,
  missingFacts: MissingFactsReportSchema,
  reduction: ReductionFactsSchema,
  modelFit: ModelFitFactsSchema,
  pipeline: PipelineFactsSummarySchema.optional(),
});

export function projectReceipt(receipt: ReceiptSummary): z.infer<typeof ReceiptSchema> {
  const common = {
    kind: "context-overflow-receipt" as const,
    packageId: receipt.packageId,
    binding: receipt.binding, status: receipt.status, decision: receipt.decision,
    readiness: receipt.readiness.status,
    tokenChange: receipt.tokenChange,
    original: receipt.original, prepared: receipt.prepared, counts: receipt.counts, warningCounts: receipt.warningCounts,
    sources: receipt.sources.map(({ id, type, hash, handle, utf8Bytes, utf16Units, evidenceCount, omissionCount }) =>
      ({ id, type, hash, handle, utf8Bytes, utf16Units, evidenceCount, omissionCount })),
  };
  return ReceiptSchema.parse(receipt.schemaVersion === 1 ? {
    ...common,
    schemaVersion: 1,
    gate: { ...receipt.gate, reasons: receipt.gate.reasons.slice(0, 2) },
  } : {
    ...common,
    schemaVersion: 2,
    evidenceCoverage: receipt.evidenceCoverage,
    gate: { ...receipt.gate, reasons: receipt.gate.reasons.slice(0, 8) },
    delivery: receipt.pipeline.delivery,
    pipeline: projectPipelineSummary(receipt.pipeline),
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
  // Link text for the human-clickable review link, so the score is visible before the
  // panel is opened. A label is not a decision: clicking it still only opens a review.
  label: z.string().min(1).max(64),
});
export const FreshnessSchema = z.strictObject({
  kind: z.literal("context-overflow-freshness"),
  status: z.enum(["match", "mismatch", "unavailable"]),
  receipt: ReceiptSchema,
  sources: z.array(z.strictObject({
    id: IdentifierSchema,
    status: z.enum(["match", "mismatch", "unavailable"]),
    capturedHash: HashSchema,
    currentHash: HashSchema.nullable(),
  })).max(INTAKE_LIMITS.maxSources),
  comparison: z.strictObject({
    captured: ReviewBindingSchema,
    current: ReviewBindingSchema,
    comparedFields: z.array(z.enum(["package-digest", "payload-digest", "anchor-revision", "case-revision", "source-content-hash"])).max(5),
    differences: z.array(z.strictObject({
      field: z.literal("source-content-hash"),
      sourceId: IdentifierSchema,
      capturedValue: HashSchema,
      currentValue: HashSchema.nullable(),
    })).max(INTAKE_LIMITS.maxSources),
  }),
});
export const RevokedSchema = z.strictObject({ status: z.literal("invalidated"), anchor: RetrievalHandleSchema });
export const HandoffResultSchema = z.strictObject({
  kind: z.literal("approved-copilot-response"),
  caseHandle: RetrievalHandleSchema,
  approval: z.strictObject({ ...DecisionSchema.shape, binding: ReviewBindingSchema }),
  deliveryDigest: HashSchema.optional(),
  model: z.string().min(1).max(128),
  response: z.strictObject({
    encoding: z.literal("display-escaped"),
    text: TextSchema.max(PLUGIN_LIMITS.maxProviderOutputBytes * 6),
    hash: HashSchema, utf8Bytes: Count.max(PLUGIN_LIMITS.maxProviderOutputBytes),
  }),
}).superRefine((result, context) => {
  if ("schemaVersion" in result.approval.binding
    && result.approval.binding.schemaVersion === 3
    && result.deliveryDigest === undefined) {
    context.addIssue({
      code: "custom",
      path: ["deliveryDigest"],
      message: "Pipeline handoff must bind the exact Evidence Coverage delivery digest.",
    });
  }
});
