import { z } from "zod";
import { ArtifactSchema, ArtifactTypeSchema, IntentSchema } from "./contracts.js";
import { DescriptionSchema, IdentifierSchema, TextSchema } from "./source.js";
import { TokenCountSchema } from "./tokenizer.js";

export const INTAKE_LIMITS = Object.freeze({
  maxSources: 32,
  maxSourceBytes: 1024 * 1024,
  maxTotalBytes: 4 * 1024 * 1024,
  maxRequestBytes: 16 * 1024,
});

export const IntakeRequestSchema = TextSchema.refine(
  (text) => text.trim().length > 0,
  "The task request must be nonblank; omit it to report unknown intent.",
).refine(
  (text) => Buffer.byteLength(text, "utf8") <= INTAKE_LIMITS.maxRequestBytes,
  "The task request exceeds the limit of 16 KiB of UTF-8.",
);

export const KnownArtifactTypeSchema = ArtifactTypeSchema.exclude(["unknown"]);
export type KnownArtifactType = z.infer<typeof KnownArtifactTypeSchema>;

const ArtifactCandidateSchema = z.strictObject({
  type: KnownArtifactTypeSchema,
  signals: z.array(IdentifierSchema).min(1),
});

export const ArtifactClassificationSchema = z.strictObject({
  method: z.literal("deterministic-v1"),
  status: z.enum(["recognized", "mixed", "unknown"]),
  type: ArtifactTypeSchema,
  candidates: z.array(ArtifactCandidateSchema).max(KnownArtifactTypeSchema.options.length),
  reason: DescriptionSchema,
}).superRefine((value, context) => {
  const types = value.candidates.map((candidate) => candidate.type);
  if (new Set(types).size !== types.length) {
    context.addIssue({ code: "custom", path: ["candidates"], message: "Artifact candidates must be distinct." });
  }
  if (value.candidates.some((candidate) => new Set(candidate.signals).size !== candidate.signals.length)) {
    context.addIssue({ code: "custom", path: ["candidates"], message: "Candidate signals must be distinct." });
  }
  const consistent = value.status === "recognized"
    ? types.length === 1 && value.type === types[0]
    : value.type === "unknown" && (value.status === "mixed" ? types.length >= 2 : types.length === 0);
  if (!consistent) {
    context.addIssue({
      code: "custom",
      path: ["status"],
      message: "Recognized means one matching type; mixed means multiple candidates; unknown means no candidates.",
    });
  }
});

export type ArtifactClassification = z.infer<typeof ArtifactClassificationSchema>;

export const IntentClassificationSchema = z.strictObject({
  method: z.enum(["deterministic-v1", "explicit-override"]),
  status: z.enum(["inferred", "explicit", "ambiguous", "unknown"]),
  intent: IntentSchema.nullable(),
  candidates: z.array(IntentSchema).max(IntentSchema.options.length),
  reason: DescriptionSchema,
}).superRefine((value, context) => {
  if (new Set(value.candidates).size !== value.candidates.length) {
    context.addIssue({ code: "custom", path: ["candidates"], message: "Intent candidates must be distinct." });
  }
  const selected = value.status === "explicit" || value.status === "inferred";
  const consistent = selected
    ? value.candidates.length === 1 && value.intent === value.candidates[0]
    : value.intent === null && (value.status === "ambiguous" ? value.candidates.length >= 1 : value.candidates.length === 0);
  if (!consistent || (value.method === "explicit-override") !== (value.status === "explicit")) {
    context.addIssue({
      code: "custom",
      path: ["status"],
      message: "Only inferred or explicit intent can select one candidate; uncertainty must leave intent null.",
    });
  }
});

export type IntentClassification = z.infer<typeof IntentClassificationSchema>;

export const IngestedSourceSchema = z.strictObject({
  artifact: ArtifactSchema.refine(
    (artifact) => artifact.byteLength > 0 && artifact.byteLength <= INTAKE_LIMITS.maxSourceBytes,
    "Intake requires a nonempty source of at most 1 MiB of UTF-8.",
  ),
  classification: ArtifactClassificationSchema,
  tokenCount: TokenCountSchema,
}).superRefine((value, context) => {
  if (value.artifact.type !== value.classification.type) {
    context.addIssue({
      code: "custom",
      path: ["artifact", "type"],
      message: "Artifact type must match classification; mixed or unknown sources keep type unknown.",
    });
  }
});

export type IngestedSource = z.infer<typeof IngestedSourceSchema>;

export const IntakeOutputSchema = z.strictObject({
  schemaVersion: z.literal(1),
  request: IntakeRequestSchema.nullable(),
  intent: IntentClassificationSchema,
  sources: z.array(IngestedSourceSchema).min(1).max(INTAKE_LIMITS.maxSources),
}).superRefine((value, context) => {
  const ids = new Set<string>();
  let totalBytes = 0;
  value.sources.forEach(({ artifact }, index) => {
    if (ids.has(artifact.id)) {
      context.addIssue({
        code: "custom",
        path: ["sources", index, "artifact", "id"],
        message: "Duplicate source ID; equal bytes must not erase distinct source identities.",
      });
    }
    ids.add(artifact.id);
    totalBytes += artifact.byteLength;
  });
  if (totalBytes > INTAKE_LIMITS.maxTotalBytes) {
    context.addIssue({ code: "custom", path: ["sources"], message: "Sources exceed the combined limit of 4 MiB." });
  }
  if (value.request === null && (value.intent.status === "inferred" || value.intent.status === "ambiguous")) {
    context.addIssue({
      code: "custom",
      path: ["intent"],
      message: "Intent may only be inferred from a separate task request, never from artifact instructions.",
    });
  }
});

export type IntakeOutput = z.infer<typeof IntakeOutputSchema>;
