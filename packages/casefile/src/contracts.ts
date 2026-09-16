import { z } from "zod";
import {
  ContextWarningSchema, DescriptionSchema, EvidenceIdSchema, EvidenceSpanSchema, HashSchema,
  IdentifierSchema, IntentSchema, ReadinessSchema, RetrievalHandleSchema, SourceRangeSchema,
  SufficiencyReportSchema, SufficiencyV2PairSchema, EvidenceGateSchema, TextSchema, TokenChangeSchema, hashText,
} from "@context-overflow/core";
import { ReviewBindingSchema } from "@context-overflow/review";

export const CASEFILE_LIMITS = Object.freeze({
  maxEvidence: 4_096,
  maxOmissions: 2_048,
  maxSources: 32,
  maxBytes: 16 * 1024 * 1024,
});

export class CaseFileError extends Error {
  override readonly name = "CaseFileError";
  readonly code: "invalid-case-file" | "digest-mismatch" | "evidence-mismatch" | "size-limit" | "unreadable";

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
  operation: z.enum(["collapse-repetition", "fold-success", "reduce-boilerplate", "restore"]),
  sourceId: IdentifierSchema,
  range: SourceRangeSchema,
  retrievalHandle: RetrievalHandleSchema,
  utf8Bytes: Count,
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

// Everything a later reader must be able to re-verify, hashed as one canonical body.
export const CaseFileBodySchema = z.strictObject({
  kind: z.literal("context-overflow-case-file"),
  schemaVersion: z.literal(1),
  method: z.literal("case-file-v1"),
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
  sufficiencyV2: SufficiencyV2PairSchema,
  gate: EvidenceGateSchema,
  tokenChange: TokenChangeSchema,
  sources: z.array(CaseFileSourceSchema).min(1).max(CASEFILE_LIMITS.maxSources),
  evidence: z.array(CaseFileEvidenceSchema).max(CASEFILE_LIMITS.maxEvidence),
  omissions: z.array(CaseFileOmissionSchema).max(CASEFILE_LIMITS.maxOmissions),
  warnings: z.array(ContextWarningSchema),
  preparedTextHash: HashSchema,
  preparedTextUtf8Bytes: Count,
  evidenceDigest: HashSchema,
  replayPromptHash: HashSchema,
});

export type CaseFileBody = z.infer<typeof CaseFileBodySchema>;

export type EvidenceDigestInput = Pick<CaseFileBody,
  "task" | "readiness" | "sufficiency" | "sufficiencyV2" | "sources" | "evidence" | "omissions" | "warnings" | "preparedTextHash">;

// Identity of the evidence itself, independent of which review generation produced it, so two
// runs over the same artifacts are comparable and a later rerun is diffable.
export function digestEvidence(input: EvidenceDigestInput): string {
  return hashText(JSON.stringify({
    task: input.task,
    readiness: input.readiness,
    sufficiency: input.sufficiency,
    sufficiencyV2: input.sufficiencyV2,
    sources: input.sources.map((source) => ({ id: source.id, type: source.type, hash: source.hash, utf8Bytes: source.utf8Bytes })),
    evidence: input.evidence.map((entry) => ({ id: entry.id, hash: entry.hash, category: entry.category, priority: entry.priority, visible: entry.visible })),
    omissions: input.omissions.map((omission) => ({ transformationId: omission.transformationId, operation: omission.operation, retrievalHandle: omission.retrievalHandle })),
    warnings: input.warnings,
    preparedTextHash: input.preparedTextHash,
  }));
}

export const CaseFileSchema = z.strictObject({
  ...CaseFileBodySchema.shape,
  bodyDigest: HashSchema,
});

export type CaseFile = z.infer<typeof CaseFileSchema>;
export type CaseFileEvidence = z.infer<typeof CaseFileEvidenceSchema>;
export type CaseFileOmission = z.infer<typeof CaseFileOmissionSchema>;

// A stable key order so an identical case always produces an identical digest.
export function canonicalBody(body: CaseFileBody): string {
  return JSON.stringify(body, Object.keys(CaseFileBodySchema.shape).sort());
}

export function digestBody(body: CaseFileBody): string {
  return hashText(canonicalBody(body));
}

export function sealCaseFile(body: CaseFileBody): CaseFile {
  const parsed = CaseFileBodySchema.parse(body);
  return CaseFileSchema.parse({ ...parsed, bodyDigest: digestBody(parsed) });
}
