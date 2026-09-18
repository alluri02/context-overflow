import { z } from "zod";
import {
  EvidenceCategorySchema,
  EvidenceIdSchema,
  SourceReferenceSchema,
} from "./contracts.js";
import { MissingFactsReportSchema } from "./missing-facts.js";
import { RepetitionCandidatesSchema } from "./repetition-candidates.js";
import { DescriptionSchema, HashSchema, IdentifierSchema, SourceRangeSchema } from "./source.js";

export const SourceSnapshotIdentitySchema = z.strictObject({
  sourceId: IdentifierSchema,
  hash: HashSchema,
});
export type SourceSnapshotIdentity = z.infer<typeof SourceSnapshotIdentitySchema>;

const SourceComparisonFactsSchema = z.strictObject({
  revision: DescriptionSchema.nullable(),
  environment: z.record(z.string(), DescriptionSchema).nullable(),
});

export const AuthorizedSourceComparisonSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("equal"),
    captured: SourceSnapshotIdentitySchema,
    current: SourceSnapshotIdentitySchema,
    capturedFacts: SourceComparisonFactsSchema,
    currentFacts: SourceComparisonFactsSchema,
  }),
  z.strictObject({
    status: z.literal("mismatch"),
    captured: SourceSnapshotIdentitySchema,
    current: SourceSnapshotIdentitySchema,
    capturedFacts: SourceComparisonFactsSchema,
    currentFacts: SourceComparisonFactsSchema,
  }),
  z.strictObject({
    status: z.literal("not-compared"),
    captured: SourceSnapshotIdentitySchema,
    current: SourceSnapshotIdentitySchema,
    capturedFacts: SourceComparisonFactsSchema,
    currentFacts: SourceComparisonFactsSchema,
    reason: DescriptionSchema,
  }),
  z.strictObject({
    status: z.literal("unavailable"),
    captured: SourceSnapshotIdentitySchema,
    current: SourceSnapshotIdentitySchema,
    capturedFacts: SourceComparisonFactsSchema,
    currentFacts: SourceComparisonFactsSchema,
    reason: DescriptionSchema,
  }),
  z.strictObject({
    status: z.literal("malformed"),
    captured: SourceSnapshotIdentitySchema,
    current: SourceSnapshotIdentitySchema,
    capturedFacts: SourceComparisonFactsSchema,
    currentFacts: SourceComparisonFactsSchema,
    reason: DescriptionSchema,
  }),
]).superRefine((comparison, context) => {
  if (comparison.status === "equal" && comparison.captured.hash !== comparison.current.hash) {
    context.addIssue({ code: "custom", path: ["current", "hash"], message: "Equal source comparisons must carry matching hashes." });
  }
  if (comparison.status === "mismatch" && comparison.captured.hash === comparison.current.hash) {
    context.addIssue({ code: "custom", path: ["current", "hash"], message: "Mismatch source comparisons must carry different hashes." });
  }
});
export type AuthorizedSourceComparison = z.infer<typeof AuthorizedSourceComparisonSchema>;

const CountSchema = z.strictObject({
  known: z.boolean(),
  value: z.number().int().nonnegative().nullable(),
  unit: z.enum(["failures", "test-files", "unknown"]),
});

export const OriginalEvidenceSchema = z.strictObject({
  id: EvidenceIdSchema,
  sourceId: IdentifierSchema,
  category: EvidenceCategorySchema,
  range: SourceRangeSchema,
  hash: HashSchema,
});
export type OriginalEvidence = z.infer<typeof OriginalEvidenceSchema>;

export const OriginalDiagnosticFailureSchema = z.strictObject({
  failureId: z.string().regex(/^failure(?::[A-Za-z0-9][A-Za-z0-9._-]*)?:\d+$/),
  sourceId: IdentifierSchema,
  evidenceIds: z.array(EvidenceIdSchema).min(1).max(64),
  citations: z.array(SourceReferenceSchema).min(1).max(64),
  messages: z.array(DescriptionSchema).max(64),
  exceptionTypes: z.array(DescriptionSchema).max(32),
  assertions: z.array(z.strictObject({ expected: DescriptionSchema, actual: DescriptionSchema })).max(16),
  frames: z.array(DescriptionSchema).max(128),
  nestedCauses: z.array(z.strictObject({ type: DescriptionSchema, message: z.string() })).max(32),
  causalSignals: z.array(z.strictObject({
    kind: z.enum([
      "nested-cause",
      "compiler-diagnostic",
      "infrastructure-cause",
      "assertion-symptom",
    ]),
    evidenceIds: z.array(EvidenceIdSchema).min(1).max(16),
  })).max(64).default([]),
});
export type OriginalDiagnosticFailure = z.infer<typeof OriginalDiagnosticFailureSchema>;

export const OriginalObservationIdSchema = z.union([
  IdentifierSchema,
  EvidenceIdSchema,
  z.string().regex(/^failure(?::[A-Za-z0-9][A-Za-z0-9._-]*)?:\d+$/),
]);

export const OriginalDiagnosticSourceSchema = z.strictObject({
  sourceId: IdentifierSchema,
  target: z.enum(["vitest", "node-v8", "python", "go", "rust", "jvm", "dotnet", "cpp-gdb", "generic", "unsupported"]),
  supported: z.boolean(),
  complete: z.boolean(),
  completenessReason: DescriptionSchema,
  failures: z.array(OriginalDiagnosticFailureSchema).max(256),
  reportedFailureCount: CountSchema,
  parsedFailureCount: z.number().int().nonnegative(),
  command: z.string().nullable(),
  exitCode: z.number().int().nullable(),
});
export type OriginalDiagnosticSource = z.infer<typeof OriginalDiagnosticSourceSchema>;

export const OriginalDiagnosticsSchema = z.strictObject({
  method: z.literal("original-diagnostics-v1"),
  sources: z.array(OriginalDiagnosticSourceSchema).max(32),
});
export type OriginalDiagnostics = z.infer<typeof OriginalDiagnosticsSchema>;

export const OriginalCompletenessSourceSchema = z.strictObject({
  sourceId: IdentifierSchema,
  sourceHash: HashSchema,
  status: z.enum(["complete", "truncated", "unknown"]),
  expectedFailureCount: z.number().int().nonnegative().nullable(),
  capturedFailureCount: z.number().int().nonnegative(),
  countUnit: z.enum(["failures", "test-files", "unknown"]),
  missingBlocks: z.array(DescriptionSchema).max(8),
});
export type OriginalCompletenessSource = z.infer<typeof OriginalCompletenessSourceSchema>;

export const OriginalCompletenessSchema = z.strictObject({
  method: z.literal("original-completeness-v1"),
  status: z.enum(["complete", "truncated", "unknown"]),
  sources: z.array(OriginalCompletenessSourceSchema).min(1).max(32),
});
export type OriginalCompleteness = z.infer<typeof OriginalCompletenessSchema>;

export const OriginalSourceMatchSchema = z.strictObject({
  evidenceId: EvidenceIdSchema,
  sourceIds: z.array(IdentifierSchema).max(32),
  reference: DescriptionSchema,
  association: z.literal("name-only"),
});

export const OriginalExactSourceMatchSchema = z.strictObject({
  sourceId: IdentifierSchema,
  sourceHash: HashSchema,
  contentLength: z.number().int().positive(),
  association: z.literal("exact-content"),
});

export const OriginalSourceMatchesSchema = z.strictObject({
  method: z.literal("original-source-matches-v1"),
  status: z.enum(["none", "unique", "ambiguous"]),
  matches: z.array(OriginalSourceMatchSchema).max(64),
  unmatchedEvidenceIds: z.array(EvidenceIdSchema).max(64),
  exactContentMatches: z.array(OriginalExactSourceMatchSchema).max(32),
  coverage: z.strictObject({
    totalPathEvidence: z.number().int().nonnegative(),
    observedPathEvidence: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }).default({ totalPathEvidence: 0, observedPathEvidence: 0, truncated: false }),
  exactContentCoverage: z.strictObject({
    totalExactContentMatches: z.number().int().nonnegative(),
    observedExactContentMatches: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }).default({ totalExactContentMatches: 0, observedExactContentMatches: 0, truncated: false }),
  unavailable: z.boolean().default(false),
  unavailableReason: DescriptionSchema.nullable().default(null),
});
export type OriginalSourceMatches = z.infer<typeof OriginalSourceMatchesSchema>;

export const ContradictionDeclarationSchema = z.strictObject({
  declarationId: IdentifierSchema,
  sourceId: IdentifierSchema,
  kind: z.enum(["overall-result", "exit-status"]),
  value: DescriptionSchema,
  outcome: z.enum(["success", "failure"]),
  citation: SourceReferenceSchema,
  runId: IdentifierSchema.nullable(),
  scopeCitations: z.array(SourceReferenceSchema).max(8),
});
export type ContradictionDeclaration = z.infer<typeof ContradictionDeclarationSchema>;

export const OriginalContradictionsSchema = z.strictObject({
  method: z.literal("original-contradictions-v1"),
  declarations: z.array(ContradictionDeclarationSchema).max(256),
});
export type OriginalContradictions = z.infer<typeof OriginalContradictionsSchema>;

export const OriginalScopeInputSchema = z.strictObject({
  sourceId: IdentifierSchema,
  sourceHash: HashSchema,
  kind: z.enum(["whole-source", "explicit-source-range"]),
  range: SourceRangeSchema.nullable(),
});
export type OriginalScopeInput = z.infer<typeof OriginalScopeInputSchema>;

export const OriginalMissingFactsSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("available"), report: MissingFactsReportSchema }),
  z.strictObject({ status: z.literal("unavailable"), reason: DescriptionSchema }),
]);
export type OriginalMissingFacts = z.infer<typeof OriginalMissingFactsSchema>;

export const OriginalAnalysisProjectionSchema = z.strictObject({
  evidence: z.array(OriginalEvidenceSchema).max(65_536),
  diagnostics: OriginalDiagnosticsSchema,
  completeness: OriginalCompletenessSchema,
  sourceMatches: OriginalSourceMatchesSchema,
  contradictions: OriginalContradictionsSchema.default({
    method: "original-contradictions-v1",
    declarations: [],
  }),
  repetition: RepetitionCandidatesSchema,
  scopes: z.array(OriginalScopeInputSchema).max(32),
  missingFacts: OriginalMissingFactsSchema,
});
export type OriginalAnalysisProjection = z.infer<typeof OriginalAnalysisProjectionSchema>;
