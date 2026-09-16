import { z } from "zod";
import {
  ContextPackageSchema,
  EvidenceIdSchema,
  RetrievalHandleSchema,
  SourceReferenceSchema,
} from "./contracts.js";
import { EVIDENCE_LIMITS, ExtractionInputSchema } from "./evidence.js";
import { HashSchema, IdentifierSchema, SourceRangeSchema, createSourceIndex, hashText } from "./source.js";
import { TokenChangeSchema, TokenizerDescriptorSchema } from "./tokenizer.js";
import {
  ClassifierVersionSchema, EvidenceContractSchema, TaskBindingSchema, WorkflowClassificationSchema,
} from "./workflow-contracts.js";

export const PREPARATION_LIMITS = Object.freeze({
  maxLines: 262_144,
  maxNeighborLines: 100,
  maxRepeatLines: 16,
  maxTransformations: 4_096,
  maxMappings: 8_224,
  maxRetrievalEntries: 4_128,
  maxWarnings: 8_192,
  maxPreparedBytes: 8 * 1024 * 1024,
  maxRootBytes: 32 * 1024 * 1024,
  maxDocumentBytes: 128 * 1024 * 1024,
  maxRestorations: 4_096,
});

export const ReductionOptionsSchema = z.strictObject({
  neighborLines: z.number().int().min(0).max(PREPARATION_LIMITS.maxNeighborLines),
});

export type ReductionOptions = z.infer<typeof ReductionOptionsSchema>;

export const DEFAULT_REDUCTION_OPTIONS: Readonly<ReductionOptions> = Object.freeze({ neighborLines: 2 });

const rootFields = {
  method: z.literal("reversible-v1"),
  intake: ExtractionInputSchema,
  options: ReductionOptionsSchema,
  tokenizer: TokenizerDescriptorSchema,
};

export const RestorationChoiceSchema = z.strictObject({
  fromCaseHandle: RetrievalHandleSchema,
  transformationId: IdentifierSchema,
  source: SourceReferenceSchema,
  retrievalHandle: RetrievalHandleSchema,
});

export type RestorationChoice = z.infer<typeof RestorationChoiceSchema>;

export const ScopedRangeRoleSchema = z.enum([
  "selected",
  "required-context",
  "mandatory-evidence",
  "uncertain",
]);

export const ScopedRangeSchema = z.strictObject({
  artifactId: IdentifierSchema,
  range: SourceRangeSchema,
  expectedHash: HashSchema,
  role: ScopedRangeRoleSchema,
});

export const ExplicitSourceScopeSchema = z.strictObject({
  kind: z.literal("explicit-source-range"),
  ranges: z.array(ScopedRangeSchema).min(1).max(PREPARATION_LIMITS.maxMappings),
});
export type ExplicitSourceScope = z.infer<typeof ExplicitSourceScopeSchema>;

const ScopedPreparationRootSchema = z.strictObject({
  schemaVersion: z.literal(3),
  method: z.literal("reversible-scoped-v1"),
  intake: ExtractionInputSchema,
  options: ReductionOptionsSchema,
  tokenizer: TokenizerDescriptorSchema,
  scope: ExplicitSourceScopeSchema,
  restorations: z.array(RestorationChoiceSchema).min(1).max(PREPARATION_LIMITS.maxRestorations).optional(),
});

export const PipelinePreparationPolicySchema = z.strictObject({
  classifierVersion: ClassifierVersionSchema,
  analysisVersion: z.literal("analysis-v1"),
  reductionPolicy: z.strictObject({ id: z.literal("reversible"), version: z.literal("v1") }),
});
export type PipelinePreparationPolicy = z.infer<typeof PipelinePreparationPolicySchema>;

const PipelinePreparationRootSchema = z.strictObject({
  schemaVersion: z.literal(4),
  method: z.literal("reversible-pipeline-v1"),
  intake: ExtractionInputSchema,
  options: ReductionOptionsSchema,
  tokenizer: TokenizerDescriptorSchema,
  policy: PipelinePreparationPolicySchema,
  task: TaskBindingSchema,
  classification: WorkflowClassificationSchema,
  evidenceContract: EvidenceContractSchema.nullable(),
  scope: ExplicitSourceScopeSchema.optional(),
  restorations: z.array(RestorationChoiceSchema).min(1).max(PREPARATION_LIMITS.maxRestorations).optional(),
}).superRefine((root, context) => {
  if (root.classification.status === "classified"
    && (root.evidenceContract === null || root.evidenceContract.workflow !== root.classification.workflow)) {
    context.addIssue({ code: "custom", path: ["evidenceContract"], message: "A classified v4 root requires its matching evidence contract." });
  }
  if ((root.task.presence === "present") !== (root.classification.taskHash !== null)) {
    context.addIssue({ code: "custom", path: ["classification", "taskHash"], message: "The v4 task binding must match the original intake task." });
  }
});

// Do not add defaults to v1: stored root identities hash its exact serialization.
export const PreparationRootSchema = z.discriminatedUnion("schemaVersion", [
  z.strictObject({ schemaVersion: z.literal(1), ...rootFields }),
  z.strictObject({
    schemaVersion: z.literal(2),
    ...rootFields,
    restorations: z.array(RestorationChoiceSchema).min(1).max(PREPARATION_LIMITS.maxRestorations),
  }),
  ScopedPreparationRootSchema,
  PipelinePreparationRootSchema,
]).superRefine((root, context) => {
  if (root.schemaVersion !== 3 && (root.schemaVersion !== 4 || root.scope === undefined)) {
    return;
  }
  const scope = root.scope;
  if (scope === undefined) {
    return;
  }
  const sources = new Map(root.intake.sources.map(({ artifact }) => [artifact.id, createSourceIndex(artifact.content)]));
  let previousArtifactId = "";
  let previousEnd = 0;
  let hasSelectedRange = false;
  for (const [position, scopedRange] of scope.ranges.entries()) {
    const path: (string | number)[] = ["scope", "ranges", position];
    const source = sources.get(scopedRange.artifactId);
    if (source === undefined) {
      context.addIssue({ code: "custom", path: [...path, "artifactId"], message: "Scoped range artifact is not present in the original intake." });
      continue;
    }
    let content: string;
    try {
      content = source.slice(scopedRange.range);
    } catch {
      context.addIssue({ code: "custom", path: [...path, "range"], message: "Scoped range offsets do not match the original source." });
      continue;
    }
    if (content.length === 0) {
      context.addIssue({ code: "custom", path: [...path, "range"], message: "Scoped ranges must be nonempty." });
    }
    if (hashText(content) !== scopedRange.expectedHash) {
      context.addIssue({ code: "custom", path: [...path, "expectedHash"], message: "Scoped range hash does not match the exact original source bytes." });
    }
    if (scopedRange.artifactId < previousArtifactId
      || (scopedRange.artifactId === previousArtifactId && scopedRange.range.utf16.start < previousEnd)) {
      context.addIssue({ code: "custom", path, message: "Scoped ranges must be in canonical artifact/range order and must not overlap." });
    }
    previousArtifactId = scopedRange.artifactId;
    previousEnd = scopedRange.range.utf16.end;
    hasSelectedRange ||= scopedRange.role === "selected";
  }
  if (!hasSelectedRange) {
    context.addIssue({ code: "custom", path: ["scope", "ranges"], message: "Scoped preparation requires at least one selected range." });
  }
});

export type PreparationRoot = z.infer<typeof PreparationRootSchema>;

export const SourceMappingSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("retained"),
    source: SourceReferenceSchema,
    outputRange: SourceRangeSchema,
  }),
  z.strictObject({
    kind: z.literal("omitted"),
    source: SourceReferenceSchema,
    outputRange: SourceRangeSchema,
    transformationId: IdentifierSchema,
    retrievalHandle: RetrievalHandleSchema,
  }),
]);

export type SourceMapping = z.infer<typeof SourceMappingSchema>;

export const EvidenceCoverageSchema = z.strictObject({
  evidenceId: EvidenceIdSchema,
  storage: z.strictObject({
    handle: RetrievalHandleSchema,
    range: SourceRangeSchema,
  }),
  outputRange: SourceRangeSchema.nullable(),
});

export type EvidenceCoverage = z.infer<typeof EvidenceCoverageSchema>;

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

// Bound attacker-controlled arrays/content before nested contracts hash every span.
export const PreparedContextSchema = z.unknown().superRefine((input, context) => {
  if (!record(input) || !record(input.context)) {
    return;
  }
  const package_ = input.context;
  for (const [owner, field, limit, prefix] of [
    [input, "mappings", PREPARATION_LIMITS.maxMappings, []],
    [input, "evidenceCoverage", EVIDENCE_LIMITS.maxSpans, []],
    [package_, "evidenceManifest", EVIDENCE_LIMITS.maxSpans, ["context"]],
    [package_, "retrievalIndex", PREPARATION_LIMITS.maxRetrievalEntries, ["context"]],
    [package_, "transformations", PREPARATION_LIMITS.maxTransformations, ["context"]],
    [package_, "warnings", PREPARATION_LIMITS.maxWarnings, ["context"]],
  ] as const) {
    const entries = owner[field];
    if (Array.isArray(entries) && entries.length > limit) {
      context.addIssue({ code: "custom", path: [...prefix, field], message: `Preparation ${field} exceeds its limit of ${limit}; partial packages are not accepted.` });
      return;
    }
  }
  if (typeof package_.preparedText === "string"
    && (package_.preparedText.length > PREPARATION_LIMITS.maxPreparedBytes
      || Buffer.byteLength(package_.preparedText, "utf8") > PREPARATION_LIMITS.maxPreparedBytes)) {
    context.addIssue({ code: "custom", path: ["context", "preparedText"], message: "Prepared payload exceeds the limit of 8 MiB." });
    return;
  }
  if (Array.isArray(package_.evidenceManifest)) {
    let bytes = 0;
    const spans: unknown[] = package_.evidenceManifest;
    for (const span of spans) {
      if (record(span) && typeof span.content === "string") {
        bytes += Buffer.byteLength(span.content, "utf8");
        if (bytes > EVIDENCE_LIMITS.maxContentBytes) {
          context.addIssue({ code: "custom", path: ["context", "evidenceManifest"], message: "Protected content exceeds the overlapping evidence limit of 16 MiB." });
          return;
        }
      }
    }
  }
}).pipe(z.strictObject({
  schemaVersion: z.literal(1),
  method: z.literal("reversible-v1"),
  caseHandle: RetrievalHandleSchema,
  context: ContextPackageSchema,
  mappings: z.array(SourceMappingSchema),
  evidenceCoverage: z.array(EvidenceCoverageSchema),
  tokenChange: TokenChangeSchema,
}));

export type PreparedContext = z.infer<typeof PreparedContextSchema>;
