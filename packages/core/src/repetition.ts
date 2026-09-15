import { z } from "zod";
import { SourceRangeSchema } from "./source.js";
import type { SourceRange } from "./source.js";
import type { EvidenceSpan, TransformationRecord } from "./contracts.js";

export const RepetitionGroupSchema = z.strictObject({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  occurrenceCount: z.number().int().min(2),
  representativeRange: SourceRangeSchema,
  omittedRange: SourceRangeSchema,
  distinguishingEvidenceIds: z.array(z.string().min(1)),
  mandatoryEvidenceIds: z.array(z.string().min(1)),
  foldable: z.boolean(),
  foldReason: z.string().min(1),
});

export const RepetitionFactsSchema = z.strictObject({
  method: z.literal("cq04-repetition-v1"),
  groups: z.array(RepetitionGroupSchema),
});

export type RepetitionGroup = z.infer<typeof RepetitionGroupSchema>;
export type RepetitionFacts = z.infer<typeof RepetitionFactsSchema>;

function overlaps(left: SourceRange, right: SourceRange): boolean {
  return left.utf16.start < right.utf16.end && right.utf16.start < left.utf16.end;
}

export function deriveRepetitionFacts(
  transformations: readonly TransformationRecord[],
  evidence: readonly EvidenceSpan[],
): RepetitionFacts {
  const groups = transformations.flatMap((record) => {
    if (record.operation !== "collapse-repetition") return [];
    const representative = record.affectedRanges[0];
    const omitted = record.affectedRanges[record.affectedRanges.length - 1];
    if (representative === undefined || omitted === undefined) return [];
    const inOmitted = evidence.filter((span) => span.artifactId === omitted.artifactId && overlaps(span.range, omitted.range));
    const inRepresentative = evidence.filter((span) => span.artifactId === representative.artifactId && overlaps(span.range, representative.range));
    const mandatoryEvidenceIds = [...new Set([...inOmitted, ...inRepresentative].map((span) => span.id))];
    const foldable = inOmitted.length === 0;
    return [{
      id: record.id, sourceId: omitted.artifactId, occurrenceCount: record.occurrenceCount,
      representativeRange: representative.range, omittedRange: omitted.range,
      distinguishingEvidenceIds: [...new Set(inRepresentative.map((span) => span.id))],
      mandatoryEvidenceIds, foldable,
      foldReason: foldable
        ? "Exact consecutive copies are foldable because no protected evidence overlaps the omitted interval."
        : "The repetition is not foldable because protected evidence overlaps the omitted interval.",
    } satisfies RepetitionGroup];
  });
  return RepetitionFactsSchema.parse({ method: "cq04-repetition-v1", groups });
}