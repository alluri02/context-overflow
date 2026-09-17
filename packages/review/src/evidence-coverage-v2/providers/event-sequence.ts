import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { accessibleEvidence, provenanceForRecords, record, sourceContent } from "./support.js";

function indexOfAny(content: string, patterns: readonly RegExp[]): number {
  const positions = patterns.flatMap((pattern) => {
    const match = pattern.exec(content);
    return match === null ? [] : [match.index];
  });
  return positions.length === 0 ? -1 : Math.min(...positions);
}

export const eventSequenceFactProvider = Object.freeze({
  id: "event_sequence",
  derive(context) {
    let orderedEventCount = 0;
    const failures = context.failureSet.failures.map((material) => {
      const content = sourceContent(context, material.failure.sourceId);
      const evidenceIds = accessibleEvidence(context, material.failure);
      const positions = [
        indexOfAny(content, [/\b(?:CI\s+run|run\s+id|workflow)\b/i]),
        material.diagnosticSource.command === null
          ? -1 : content.indexOf(material.diagnosticSource.command),
        ...material.failure.citations.map(({ range }) => range.utf16.start),
        indexOfAny(content, [
          /Process completed with exit code \d+/i,
          /\boverall result:\s*(?:passed|failed)\b/i,
          /\b(?:build|job|step)\s+failed\b/i,
        ]),
      ].filter((position) => position >= 0);
      const distinct = [...new Set(positions)].sort((left, right) => left - right);
      orderedEventCount += distinct.length;
      const hasDiagnostic = evidenceIds.length > 0;
      const hasAssertionSequence = material.failure.assertions.length > 0
        && material.failure.frames.length > 0;
      const hasCiSequence = material.diagnosticSource.command !== null
        && distinct.length >= 3;
      const status = hasDiagnostic && (hasAssertionSequence || hasCiSequence
        || material.failure.nestedCauses.length > 0)
        ? "satisfied" : hasDiagnostic && distinct.length >= 2 ? "partial" : "absent";
      return record(
        material,
        status,
        evidenceIds,
        status === "satisfied"
          ? ["ordered-failure-sequence"]
          : status === "partial" ? ["incomplete-failure-sequence"] : ["failure-sequence-unavailable"],
      );
    });
    return {
      failures,
      orderedEventCount,
      provenanceIds: provenanceForRecords(context, failures),
    };
  },
} satisfies EvidenceCoverageFactProvider);
