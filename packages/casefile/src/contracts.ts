import { z } from "zod";
import {
  ContextWarningSchema, DescriptionSchema, EvidenceIdSchema, EvidenceSpanSchema, HashSchema,
  IdentifierSchema, IntentSchema, ReadinessSchema, RetrievalHandleSchema, SourceRangeSchema,
  SufficiencyReportSchema, EvidenceCoverageV2ReportSchema, EvidenceGateSchema, TextSchema, TokenChangeSchema, hashText,
} from "@context-overflow/core";
import { PipelineCaseFileProjectionSchema, ReviewBindingSchema } from "@context-overflow/review";

export const CASEFILE_LIMITS = Object.freeze({
  maxEvidence: 4_096,
  maxOmissions: 2_048,
  maxSources: 32,
  maxBytes: 16 * 1024 * 1024,
});

export class CaseFileError extends Error {
  override readonly name = "CaseFileError";
  readonly code: "invalid-case-file" | "unsupported-version" | "digest-mismatch" | "evidence-mismatch" | "size-limit" | "unreadable";

  constructor(code: CaseFileError["code"], message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const CaseFileEvidenceSchema = z.strictObject({
  id: EvidenceIdSchema,
  sourceId: IdentifierSchema,
  category: EvidenceSpanSchema.shape.category,
  range: SourceRangeSchema,
  hash: HashSchema,
  content: TextSchema,
  priority: z.number().int().min(0).max(100),
  visible: z.boolean(),
}).superRefine((entry, context) => {
  if (entry.hash !== hashText(entry.content)) {
    context.addIssue({ code: "custom", path: ["hash"], message: "Evidence hash must match the exact recorded occurrence bytes." });
  }
});

export const CaseFileOmissionSchema = z.strictObject({
  transformationId: IdentifierSchema,
  operation: z.enum(["collapse-repetition", "fold-success", "reduce-boilerplate", "scope-omission", "restore"]),
  sourceId: IdentifierSchema,
  range: SourceRangeSchema,
  retrievalHandle: RetrievalHandleSchema,
  utf8Bytes: Count,
});

export const CaseFilePipelineOmissionSchema = CaseFileOmissionSchema.extend({
  content: TextSchema.nullable(),
}).superRefine((entry, context) => {
  if (entry.content === null) return;
  if (Buffer.byteLength(entry.content, "utf8") !== entry.utf8Bytes
    || entry.content.length !== entry.range.utf16.end - entry.range.utf16.start) {
    context.addIssue({
      code: "custom",
      path: ["content"],
      message: "Embedded omission content must match the recorded UTF-8 byte length and UTF-16 range.",
    });
  }
  if (`blob:${hashText(entry.content)}` !== entry.retrievalHandle) {
    context.addIssue({
      code: "custom",
      path: ["content"],
      message: "Embedded omission content must match its retrieval handle.",
    });
  }
});

export const CaseFileSourceSchema = z.strictObject({
  id: IdentifierSchema,
  name: DescriptionSchema,
  type: z.string().min(1),
  hash: HashSchema,
  handle: RetrievalHandleSchema,
  utf8Bytes: Count,
  evidenceCount: Count,
  omissionCount: Count,
  supplied: z.literal(true),
});

const CaseFileBodyCommonShape = {
  kind: z.literal("context-overflow-case-file"),
  producer: z.strictObject({ name: z.literal("context-overflow"), version: DescriptionSchema }),
  producedAt: z.iso.datetime({ offset: true }),
  task: z.strictObject({
    request: DescriptionSchema.nullable(),
    intent: IntentSchema.nullable(),
    intentStatus: z.enum(["inferred", "explicit", "ambiguous", "unknown"]),
  }),
  binding: ReviewBindingSchema,
  readiness: ReadinessSchema,
  sufficiency: SufficiencyReportSchema,
  gate: EvidenceGateSchema,
  tokenChange: TokenChangeSchema,
  sources: z.array(CaseFileSourceSchema).min(1).max(CASEFILE_LIMITS.maxSources),
  evidence: z.array(CaseFileEvidenceSchema).max(CASEFILE_LIMITS.maxEvidence),
  warnings: z.array(ContextWarningSchema),
  preparedTextHash: HashSchema,
  preparedTextUtf8Bytes: Count,
  evidenceDigest: HashSchema,
  replayPromptHash: HashSchema,
} as const;

export const LegacyCaseFileBodySchema = z.strictObject({
  ...CaseFileBodyCommonShape,
  schemaVersion: z.literal(1),
  method: z.literal("case-file-v1"),
  omissions: z.array(CaseFileOmissionSchema).max(CASEFILE_LIMITS.maxOmissions),
});

export const CaseFileOmissionPortabilitySchema = z.strictObject({
  status: z.enum(["none", "embedded", "partial", "handle-only"]),
  embeddedCount: Count,
  handleOnlyCount: Count,
});

export const PipelineCaseFileBodySchema = z.strictObject({
  ...CaseFileBodyCommonShape,
  schemaVersion: z.literal(2),
  method: z.literal("case-file-v2"),
  omissions: z.array(CaseFilePipelineOmissionSchema).max(CASEFILE_LIMITS.maxOmissions),
  portable: z.strictObject({
    omissions: CaseFileOmissionPortabilitySchema,
  }),
  evidenceCoverageV2: EvidenceCoverageV2ReportSchema.optional(),
  pipeline: PipelineCaseFileProjectionSchema,
}).superRefine((body, context) => {
  const actual = omissionPortability({ schemaVersion: 1, omissions: body.omissions });
  const recorded = body.portable.omissions;
  if (recorded.embeddedCount !== actual.embeddedCount
    || recorded.handleOnlyCount !== actual.handleOnlyCount
    || recorded.status !== actual.status) {
    context.addIssue({
      code: "custom",
      path: ["portable", "omissions"],
      message: "Portable omission status and counts must describe the omission bytes actually embedded in this export.",
    });
  }
  if (stableCanonicalJson(body.pipeline.legacyScore) !== stableCanonicalJson(body.sufficiency)) {
    context.addIssue({
      code: "custom",
      path: ["pipeline", "legacyScore"],
      message: "The pipeline legacy score must be the same report shown by the case-file gate.",
    });
  }
  if ("pipeline" in body.binding) {
    const binding = body.binding.pipeline;
    const binary = body.pipeline.classificationEnvelope.binary;
    const bindingClassification = "label" in binding.classification ? binding.classification : null;
    const sourceBindings = binary.inputBinding.sourceBindings.map(({ id, hash }) => ({ sourceId: id, hash }));
    if (body.pipeline.assessment.handle !== binding.assessment.handle
      || body.pipeline.assessment.digest !== binding.assessment.digest
      || body.pipeline.assessment.schemaVersion !== binding.assessment.schemaVersion
      || body.pipeline.projectionIdentity.digest !== binding.projection.digest
      || body.pipeline.projectionIdentity.schemaVersion !== binding.projection.schemaVersion
      || body.pipeline.projectionIdentity.kind !== binding.projection.kind
      || binary.inputBinding.taskHash !== binding.task
      || stableCanonicalJson(sourceBindings) !== stableCanonicalJson(binding.sources)
      || bindingClassification === null
      || body.pipeline.classification.label !== bindingClassification.label
      || body.pipeline.classification.routing !== bindingClassification.routing
      || body.pipeline.classification.classifierVersion !== bindingClassification.classifierVersion
      || body.pipeline.policy.classifierVersion !== binding.policy.classifierVersion
      || body.pipeline.policy.analysisVersion !== binding.policy.analysisVersion
      || body.pipeline.policy.reductionPolicy.version !== binding.policy.reductionPolicyVersion) {
      context.addIssue({
        code: "custom",
        path: ["pipeline"],
        message: "Pipeline metadata must match the additive review binding and classification input binding.",
      });
    }
  } else {
    context.addIssue({
      code: "custom",
      path: ["binding"],
      message: "A pipeline case file requires a versioned pipeline review binding.",
    });
  }
});

// Everything a later reader must be able to re-verify, hashed as one canonical body.
export const CaseFileBodySchema = z.discriminatedUnion("schemaVersion", [
  LegacyCaseFileBodySchema,
  PipelineCaseFileBodySchema,
]);

export type LegacyCaseFileBody = z.infer<typeof LegacyCaseFileBodySchema>;
export type PipelineCaseFileBody = z.infer<typeof PipelineCaseFileBodySchema>;
export type CaseFileBody = z.infer<typeof CaseFileBodySchema>;

export type EvidenceDigestInput = Pick<LegacyCaseFileBody,
  "task" | "readiness" | "sufficiency" | "sources" | "evidence" | "omissions" | "warnings" | "preparedTextHash">;

// Identity of the evidence itself, independent of which review generation produced it, so two
// runs over the same artifacts are comparable and a later rerun is diffable.
export function digestEvidence(input: EvidenceDigestInput): string {
  return hashText(JSON.stringify({
    task: input.task,
    readiness: input.readiness,
    sufficiency: input.sufficiency,
    sources: input.sources.map((source) => ({ id: source.id, type: source.type, hash: source.hash, utf8Bytes: source.utf8Bytes })),
    evidence: input.evidence.map((entry) => ({ id: entry.id, hash: entry.hash, category: entry.category, priority: entry.priority, visible: entry.visible })),
    omissions: input.omissions.map((omission) => ({ transformationId: omission.transformationId, operation: omission.operation, retrievalHandle: omission.retrievalHandle })),
    warnings: input.warnings,
    preparedTextHash: input.preparedTextHash,
  }));
}

const LegacyCaseFileSchema = z.strictObject({
  ...LegacyCaseFileBodySchema.shape,
  bodyDigest: HashSchema,
});

const PipelineCaseFileSchema = PipelineCaseFileBodySchema.safeExtend({
  bodyDigest: HashSchema,
});

export const CaseFileSchema = z.discriminatedUnion("schemaVersion", [
  LegacyCaseFileSchema,
  PipelineCaseFileSchema,
]);

export type CaseFile = z.infer<typeof CaseFileSchema>;
export type CaseFileEvidence = z.infer<typeof CaseFileEvidenceSchema>;
export type CaseFileOmission = z.infer<typeof CaseFileOmissionSchema>;
export type CaseFilePipelineOmission = z.infer<typeof CaseFilePipelineOmissionSchema>;
export type CaseFileOmissionPortability = z.infer<typeof CaseFileOmissionPortabilitySchema>;

export function omissionPortability(input: {
  readonly schemaVersion: 1 | 2;
  readonly omissions: readonly unknown[];
  readonly portable?: { readonly omissions: CaseFileOmissionPortability };
}): CaseFileOmissionPortability {
  if (input.schemaVersion === 2 && input.portable !== undefined) {
    return input.portable.omissions;
  }
  const embeddedCount = input.omissions.filter((entry) =>
    typeof entry === "object" && entry !== null && "content" in entry
      && (entry as { readonly content?: string | null }).content !== undefined
      && (entry as { readonly content?: string | null }).content !== null).length;
  const handleOnlyCount = input.omissions.length - embeddedCount;
  return {
    status: input.omissions.length === 0 ? "none" : embeddedCount === 0 ? "handle-only" : "partial",
    embeddedCount,
    handleOnlyCount,
  };
}

function stableCanonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableCanonicalJson(entry)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) =>
      `${JSON.stringify(key)}:${stableCanonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// Legacy v1 intentionally retains its historical replacer-array digest semantics.
export function canonicalBody(body: CaseFileBody): string {
  if (body.schemaVersion === 1) {
    return JSON.stringify(body, Object.keys(LegacyCaseFileBodySchema.shape).sort());
  }
  return stableCanonicalJson(body);
}

export function digestBody(body: CaseFileBody): string {
  return hashText(canonicalBody(body));
}

export function sealCaseFile(body: CaseFileBody): CaseFile {
  const parsed = CaseFileBodySchema.parse(body);
  return CaseFileSchema.parse({ ...parsed, bodyDigest: digestBody(parsed) });
}
