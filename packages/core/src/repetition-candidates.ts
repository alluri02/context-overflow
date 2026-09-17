import { z } from "zod";
import { SourceRangeSchema, createSourceIndex } from "./source.js";
import type { EvidenceSpan } from "./contracts.js";

const CandidateSchema = z.strictObject({
  sourceId: z.string().min(1), occurrenceCount: z.number().int().min(2),
  representativeRange: SourceRangeSchema, repeatedRange: SourceRangeSchema,
  foldable: z.boolean(), reason: z.string().min(1),
});

export const RepetitionCandidatesSchema = z.strictObject({
  method: z.literal("cq04-repetition-candidates-v1"), candidates: z.array(CandidateSchema).max(128),
});
export type RepetitionCandidates = z.infer<typeof RepetitionCandidatesSchema>;

export function deriveRepetitionCandidates(
  sources: readonly { id: string; content: string }[], evidence: readonly EvidenceSpan[],
): RepetitionCandidates {
  const candidates = [] as Array<z.infer<typeof CandidateSchema>>;
  for (const source of sources) {
    const index = createSourceIndex(source.content);
    const lines = source.content.split(/(?<=\n)/);
    let position = 0;
    while (position < lines.length) {
      const line = lines[position] ?? "";
      if (line.trim().length === 0) { position += 1; continue; }
      let end = position + 1;
      while (end < lines.length && lines[end] === line) end += 1;
      if (end - position >= 2) {
        const startOffset = lines.slice(0, position).join("").length;
        const representativeRange = index.rangeFor(startOffset, startOffset + line.length);
        const repeatedRange = index.rangeFor(startOffset + line.length, startOffset + line.length * (end - position));
        const protectedEvidence = evidence.some((span) => span.artifactId === source.id
          && span.range.utf16.start < repeatedRange.utf16.end && repeatedRange.utf16.start < span.range.utf16.end);
        candidates.push({ sourceId: source.id, occurrenceCount: end - position, representativeRange, repeatedRange,
          foldable: !protectedEvidence, reason: protectedEvidence ? "Protected evidence overlaps the repeated interval." : "Exact consecutive lines have no protected evidence in the repeated interval." });
      }
      position = end;
    }
  }
  return RepetitionCandidatesSchema.parse({ method: "cq04-repetition-candidates-v1", candidates: candidates.slice(0, 128) });
}