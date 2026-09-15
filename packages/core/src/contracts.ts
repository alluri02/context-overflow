import { z } from "zod";
import {
  DescriptionSchema,
  HashSchema,
  IdentifierSchema,
  SourceError,
  SourceRangeSchema,
  TextSchema,
  evidenceIdFor,
  hashText,
  sliceSource,
} from "./source.js";
import { TokenChangeSchema, TokenCountSchema } from "./tokenizer.js";

const NonnegativeIntegerSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const MetadataSchema = z.record(z.string(), z.json());
const TimestampSchema = z.iso.datetime({ offset: true });

export const ArtifactTypeSchema = z.enum([
  "unknown",
  "test-output",
  "build-output",
  "stack-trace",
  "log",
  "source",
  "diff",
  "issue",
  "chat",
]);

export const IntentSchema = z.enum(["diagnose", "explain", "summarize", "review", "implement"]);

export type ArtifactType = z.infer<typeof ArtifactTypeSchema>;
export type Intent = z.infer<typeof IntentSchema>;

export const ArtifactSchema = z.strictObject({
  id: IdentifierSchema,
  type: ArtifactTypeSchema,
  name: DescriptionSchema,
  content: TextSchema,
  encoding: z.literal("utf-8"),
  timestamp: TimestampSchema.nullable(),
  metadata: MetadataSchema,
  byteLength: NonnegativeIntegerSchema,
  hash: HashSchema,
}).superRefine((artifact, context) => {
  if (artifact.byteLength !== Buffer.byteLength(artifact.content, "utf8")) {
    context.addIssue({
      code: "custom",
      path: ["byteLength"],
      message: "Byte length must match the exact UTF-8 source content.",
    });
  }
  if (artifact.hash !== hashText(artifact.content)) {
    context.addIssue({
      code: "custom",
      path: ["hash"],
      message: "Hash must match the exact UTF-8 source content.",
    });
  }
}, { when: (payload) => payload.issues.length === 0 });

export type Artifact = z.infer<typeof ArtifactSchema>;
export type ArtifactInput = Omit<Artifact, "encoding" | "byteLength" | "hash">;

export function createArtifact(input: ArtifactInput): Artifact {
  return ArtifactSchema.parse({
    ...input,
    encoding: "utf-8",
    byteLength: Buffer.byteLength(TextSchema.parse(input.content), "utf8"),
    hash: hashText(input.content),
  });
}

export const EvidenceCategorySchema = z.enum([
  "error-message",
  "exception-type",
  "stack-frame",
  "failing-test",
  "path",
  "line-number",
  "timestamp",
  "identifier",
  "version",
  "command",
  "code",
  "diff",
]);

export type EvidenceCategory = z.infer<typeof EvidenceCategorySchema>;

export const EvidenceIdSchema = z.string().regex(
  /^evidence:[A-Za-z0-9][A-Za-z0-9._-]*:\d+:\d+:[A-Za-z0-9][A-Za-z0-9._-]*$/,
  "Expected an evidence ID derived from a source ID, UTF-16 range, and category.",
);

export const SourceReferenceSchema = z.strictObject({
  artifactId: IdentifierSchema,
  range: SourceRangeSchema,
});

export type SourceReference = z.infer<typeof SourceReferenceSchema>;

export const EvidenceSpanSchema = z.strictObject({
  id: EvidenceIdSchema,
  artifactId: IdentifierSchema,
  range: SourceRangeSchema,
  content: TextSchema.refine((value) => value.length > 0, "Evidence content must not be empty."),
  category: EvidenceCategorySchema,
  confidence: z.number().min(0).max(1),
  protectionReason: DescriptionSchema,
  hash: HashSchema,
}).superRefine((span, context) => {
  if (span.id !== evidenceIdFor(span.artifactId, span.range, span.category)) {
    context.addIssue({
      code: "custom",
      path: ["id"],
      message: "Evidence ID must identify this source, UTF-16 range, and category, not just its content.",
    });
  }
  if (span.range.utf16.end - span.range.utf16.start !== span.content.length) {
    context.addIssue({
      code: "custom",
      path: ["range", "utf16"],
      message: "UTF-16 range length must match the exact evidence content.",
    });
  }
  if (span.range.utf8.end - span.range.utf8.start !== Buffer.byteLength(span.content, "utf8")) {
    context.addIssue({
      code: "custom",
      path: ["range", "utf8"],
      message: "UTF-8 range length must match the exact evidence bytes.",
    });
  }
  if (span.hash !== hashText(span.content)) {
    context.addIssue({
      code: "custom",
      path: ["hash"],
      message: "Hash must match the exact evidence content.",
    });
  }
}, { when: (payload) => payload.issues.length === 0 });

export type EvidenceSpan = z.infer<typeof EvidenceSpanSchema>;

export function validateEvidenceSpan(source: Artifact, input: unknown): EvidenceSpan {
  const artifact = ArtifactSchema.parse(source);
  const span = EvidenceSpanSchema.parse(input);
  if (span.artifactId !== artifact.id) {
    throw new SourceError("Evidence artifact ID does not match the supplied source.");
  }
  if (sliceSource(artifact.content, span.range) !== span.content) {
    throw new SourceError("Evidence content does not match its range in the original source.");
  }
  return span;
}

export const RetrievalHandleSchema = z.string().length(76).regex(
  /^blob:sha256:[0-9a-f]{64}$/,
  "Expected an opaque blob:sha256:<64 lowercase hexadecimal digits> handle, not a filesystem path.",
);

export const RetrievalEntrySchema = z.strictObject({
  handle: RetrievalHandleSchema,
  hash: HashSchema,
  byteLength: NonnegativeIntegerSchema,
  sources: z.array(SourceReferenceSchema).min(1),
  evidenceIds: z.array(EvidenceIdSchema),
}).superRefine((entry, context) => {
  if (entry.handle !== `blob:${entry.hash}`) {
    context.addIssue({
      code: "custom",
      path: ["handle"],
      message: "Retrieval handle must identify the entry's content hash.",
    });
  }
  entry.sources.forEach((source, index) => {
    if (source.range.utf8.end - source.range.utf8.start !== entry.byteLength) {
      context.addIssue({
        code: "custom",
        path: ["sources", index, "range", "utf8"],
        message: "Each source occurrence must have the stored blob's byte length.",
      });
    }
  });
});

export type RetrievalEntry = z.infer<typeof RetrievalEntrySchema>;

const transformationFields = {
  id: IdentifierSchema,
  affectedRanges: z.array(SourceReferenceSchema).min(1),
  tokenChange: TokenChangeSchema,
  retrievalHandle: RetrievalHandleSchema,
  reason: DescriptionSchema,
};

export const TransformationRecordSchema = z.discriminatedUnion("operation", [
  z.strictObject({
    ...transformationFields,
    operation: z.literal("collapse-repetition"),
    occurrenceCount: z.number().int().min(2).max(Number.MAX_SAFE_INTEGER),
  }),
  z.strictObject({ ...transformationFields, operation: z.literal("fold-success") }),
  z.strictObject({ ...transformationFields, operation: z.literal("reduce-boilerplate") }),
  z.strictObject({ ...transformationFields, operation: z.literal("scope-omission") }),
  z.strictObject({ ...transformationFields, operation: z.literal("restore") }),
]);

export type TransformationRecord = z.infer<typeof TransformationRecordSchema>;

export const ContextWarningSchema = z.strictObject({
  code: z.enum([
    "malformed-input",
    "truncated-input",
    "conflicting-evidence",
    "missing-evidence",
    "ambiguous-input",
    "integrity-failure",
  ]),
  severity: z.enum(["info", "warning", "error"]),
  message: DescriptionSchema,
  sources: z.array(SourceReferenceSchema),
});

export const ReadinessSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("unvalidated"), reasons: z.array(DescriptionSchema).min(1) }),
  z.strictObject({ status: z.literal("needs-evidence"), reasons: z.array(DescriptionSchema).min(1) }),
  z.strictObject({ status: z.literal("blocked"), reasons: z.array(DescriptionSchema).min(1) }),
  z.strictObject({ status: z.literal("ready") }),
]);

export type ContextWarning = z.infer<typeof ContextWarningSchema>;
export type Readiness = z.infer<typeof ReadinessSchema>;

function checkUnique(values: string[], path: string, context: z.RefinementCtx): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    if (seen.has(value)) {
      context.addIssue({
        code: "custom",
        path: [path, index],
        message: "Duplicate identity; distinct occurrences must retain distinct provenance.",
      });
    }
    seen.add(value);
  });
}

export const ContextPackageSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: IdentifierSchema,
  preparedText: TextSchema,
  evidenceManifest: z.array(EvidenceSpanSchema),
  retrievalIndex: z.array(RetrievalEntrySchema),
  transformations: z.array(TransformationRecordSchema),
  warnings: z.array(ContextWarningSchema),
  readiness: ReadinessSchema,
}).superRefine((value, context) => {
  checkUnique(value.evidenceManifest.map((span) => span.id), "evidenceManifest", context);
  checkUnique(value.retrievalIndex.map((entry) => entry.handle), "retrievalIndex", context);
  checkUnique(value.transformations.map((record) => record.id), "transformations", context);
  const evidenceIds = new Set(value.evidenceManifest.map((span) => span.id));
  const handles = new Set(value.retrievalIndex.map((entry) => entry.handle));
  value.retrievalIndex.forEach((entry, index) => {
    if (entry.evidenceIds.some((id) => !evidenceIds.has(id))) {
      context.addIssue({
        code: "custom",
        path: ["retrievalIndex", index, "evidenceIds"],
        message: "Retrieval evidence IDs must exist in the evidence manifest.",
      });
    }
  });
  value.transformations.forEach((record, index) => {
    if (!handles.has(record.retrievalHandle)) {
      context.addIssue({
        code: "custom",
        path: ["transformations", index, "retrievalHandle"],
        message: "Transformation retrieval handle must exist in the retrieval index.",
      });
    }
  });
  if (value.readiness.status === "ready" && value.warnings.some((warning) => warning.severity === "error")) {
    context.addIssue({
      code: "custom",
      path: ["readiness"],
      message: "A package with error-level warnings cannot declare ready status.",
    });
  }
});

export type ContextPackage = z.infer<typeof ContextPackageSchema>;

export const ReceiptItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("preserved"),
    description: DescriptionSchema,
    evidenceIds: z.array(EvidenceIdSchema).min(1),
  }),
  z.strictObject({
    kind: z.literal("reduced"),
    description: DescriptionSchema,
    transformationId: IdentifierSchema,
  }),
  z.strictObject({
    kind: z.literal("omitted"),
    description: DescriptionSchema,
    retrievalHandle: RetrievalHandleSchema,
  }),
  z.strictObject({
    kind: z.literal("contradictory"),
    description: DescriptionSchema,
    evidenceIds: z.array(EvidenceIdSchema).min(2),
  }),
  z.strictObject({
    kind: z.literal("missing"),
    description: DescriptionSchema,
    requestedEvidence: DescriptionSchema,
  }),
]);

export const ContextReceiptSchema = z.strictObject({
  schemaVersion: z.literal(1),
  packageId: IdentifierSchema,
  summary: DescriptionSchema,
  items: z.array(ReceiptItemSchema),
  tokenChange: TokenChangeSchema,
  warnings: z.array(ContextWarningSchema),
  readiness: ReadinessSchema,
});

export type ContextReceipt = z.infer<typeof ContextReceiptSchema>;

export const ModelUsageSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("measured"),
    inputTokens: NonnegativeIntegerSchema,
    outputTokens: NonnegativeIntegerSchema,
  }),
  z.strictObject({ status: z.literal("unavailable"), reason: DescriptionSchema }),
]);

export const EvaluationRunSchema = z.strictObject({
  contextTokens: TokenCountSchema,
  latencyMs: z.number().nonnegative(),
  modelUsage: ModelUsageSchema,
  rubric: z.strictObject({
    rootCauseCorrect: z.boolean(),
    evidenceRecall: z.number().min(0).max(1),
    provenanceCoverage: z.number().min(0).max(1),
    integrityPassed: z.boolean(),
    omissionsRetrievable: z.boolean(),
    notes: DescriptionSchema,
  }),
});

const evaluationFields = {
  schemaVersion: z.literal(1),
  caseId: IdentifierSchema,
  question: DescriptionSchema,
  model: z.strictObject({
    provider: DescriptionSchema,
    name: DescriptionSchema,
    settings: MetadataSchema,
  }),
  repeatCount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
};

const pairedRuns = {
  baseline: z.array(EvaluationRunSchema).min(1),
  prepared: z.array(EvaluationRunSchema).min(1),
};

export const EvaluationResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    ...evaluationFields,
    ...pairedRuns,
    status: z.literal("completed"),
    measuredAt: TimestampSchema,
  }),
  z.strictObject({
    ...evaluationFields,
    ...pairedRuns,
    status: z.literal("recorded"),
    recordedAt: TimestampSchema,
    recordingSource: DescriptionSchema,
  }),
  z.strictObject({
    ...evaluationFields,
    status: z.literal("unavailable"),
    reason: DescriptionSchema,
  }),
]).superRefine((result, context) => {
  if (result.status !== "unavailable") {
    if (result.baseline.length !== result.repeatCount || result.prepared.length !== result.repeatCount) {
      context.addIssue({
        code: "custom",
        path: ["repeatCount"],
        message: "Both baseline and prepared runs must match the declared repeat count.",
      });
    }
    result.baseline.forEach((baseline, index) => {
      const prepared = result.prepared[index];
      if (prepared && JSON.stringify(baseline.contextTokens.tokenizer) !== JSON.stringify(prepared.contextTokens.tokenizer)) {
        context.addIssue({
          code: "custom",
          path: ["prepared", index, "contextTokens", "tokenizer"],
          message: "Paired context counts must use the same tokenizer descriptor.",
        });
      }
    });
  }
});

export type EvaluationResult = z.infer<typeof EvaluationResultSchema>;

export const ArtifactOutputSchema = z.strictObject({
  schemaVersion: z.literal(1),
  artifact: ArtifactSchema,
  tokenCount: TokenCountSchema,
});

export type ArtifactOutput = z.infer<typeof ArtifactOutputSchema>;
