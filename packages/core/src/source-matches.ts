import { z } from "zod";
import { EvidenceIdSchema } from "./contracts.js";
import { DescriptionSchema, IdentifierSchema, hashText } from "./source.js";
import type { EvidenceSpan } from "./contracts.js";

const SourceMatchSchema = z.strictObject({
  evidenceId: EvidenceIdSchema,
  sourceIds: z.array(IdentifierSchema).max(32),
  reference: DescriptionSchema,
});

const ExactContentMatchSchema = z.strictObject({
  sourceId: IdentifierSchema,
  sourceHash: z.string().length(71),
  contentLength: z.number().int().positive(),
});

const SourceMatchCoverageSchema = z.strictObject({
  totalPathEvidence: z.number().int().nonnegative(),
  observedPathEvidence: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
const ExactContentCoverageSchema = z.strictObject({
  totalExactContentMatches: z.number().int().nonnegative(),
  observedExactContentMatches: z.number().int().nonnegative(),
  truncated: z.boolean(),
});

export const SourceMatchesReportSchema = z.strictObject({
  method: z.literal("cq01-source-matches-v1"),
  status: z.enum(["none", "unique", "ambiguous"]),
  matches: z.array(SourceMatchSchema).max(64),
  unmatchedEvidenceIds: z.array(EvidenceIdSchema).max(64),
  exactContentMatches: z.array(ExactContentMatchSchema).max(32),
  coverage: SourceMatchCoverageSchema,
  exactContentCoverage: ExactContentCoverageSchema,
  filesystemLookup: z.literal(false),
  fuzzyMatching: z.literal(false),
});

export type SourceMatchesReport = z.infer<typeof SourceMatchesReportSchema>;

interface SourceCandidate {
  readonly id: string;
  readonly name: string;
}

function normalized(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
}

function matchesName(reference: string, name: string): boolean {
  const path = normalized(reference);
  const candidate = normalized(name);
  return path === candidate || path.endsWith(`/${candidate}`);
}

export function deriveSourceMatches(
  evidence: readonly EvidenceSpan[],
  sources: readonly SourceCandidate[],
): SourceMatchesReport {
  const matches = [] as Array<z.infer<typeof SourceMatchSchema>>;
  const unmatchedEvidenceIds: string[] = [];
  const candidateIds = new Set<string>();
  let totalPathEvidence = 0;
  for (const span of evidence) {
    if (span.category !== "path") continue;
    totalPathEvidence += 1;
    const sourceIds = sources.filter((source) => matchesName(span.content, source.name)).map((source) => source.id).sort();
    for (const sourceId of sourceIds) candidateIds.add(sourceId);
    if (sourceIds.length === 0) {
      if (unmatchedEvidenceIds.length < 64) unmatchedEvidenceIds.push(span.id);
      continue;
    }
    if (matches.length < 64) matches.push({ evidenceId: span.id, sourceIds, reference: span.content });
  }
  return SourceMatchesReportSchema.parse({
    method: "cq01-source-matches-v1",
    status: candidateIds.size === 0 ? "none" : candidateIds.size === 1 ? "unique" : "ambiguous",
    matches,
    unmatchedEvidenceIds,
    exactContentMatches: [],
    exactContentCoverage: {
      totalExactContentMatches: 0,
      observedExactContentMatches: 0,
      truncated: false,
    },
    coverage: {
      totalPathEvidence,
      observedPathEvidence: matches.length + unmatchedEvidenceIds.length,
      truncated: matches.length + unmatchedEvidenceIds.length < totalPathEvidence,
    },
    filesystemLookup: false,
    fuzzyMatching: false,
  });
}

export function withExactContentMatches(
  report: SourceMatchesReport,
  pastedBlocks: readonly string[],
  sources: readonly { id: string; content: string }[],
): SourceMatchesReport {
  const allExactContentMatches = pastedBlocks.flatMap((block) => sources
    .filter((source) => block.length > 0 && source.content === block)
    .map((source) => ({ sourceId: source.id, sourceHash: hashText(source.content), contentLength: source.content.length })))
    .filter((match, index, all) => all.findIndex((candidate) => candidate.sourceId === match.sourceId) === index);
  const exactContentMatches = allExactContentMatches.slice(0, 32);
  const candidateIds = new Set([...report.matches.flatMap((match) => match.sourceIds), ...allExactContentMatches.map((match) => match.sourceId)]);
  const status = candidateIds.size === 0 ? "none" : candidateIds.size === 1 ? "unique" : "ambiguous";
  return SourceMatchesReportSchema.parse({
    ...report,
    status,
    exactContentMatches,
    exactContentCoverage: {
      totalExactContentMatches: allExactContentMatches.length,
      observedExactContentMatches: exactContentMatches.length,
      truncated: exactContentMatches.length < allExactContentMatches.length,
    },
  });
}