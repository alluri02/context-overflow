import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { accessibleEvidence, elidedStackFrameIds, provenanceForRecords, record, unique } from "./support.js";

const LOCUS_CATEGORIES = [
  "stack-frame",
  "path",
  "line-number",
  "failing-test",
] as const;

export const failureLocusFactProvider = Object.freeze({
  id: "failure_locus",
  derive(context) {
    const elided = elidedStackFrameIds(context);
    const evidenceContent = new Map(
      context.input.optimization.noise.preparedContext.context.evidenceManifest
        .map(({ id, content }) => [id, content]),
    );
    const failures = context.failureSet.failures.map((material) => {
      const direct = accessibleEvidence(context, material.failure, LOCUS_CATEGORIES)
        .filter((id) => !elided.has(id));
      const nestedLocators = context.evidenceAccess.records.flatMap(({ occurrence, status }) =>
        occurrence.sourceId === material.failure.sourceId
          && (status === "visible" || status === "verified-retrievable")
          && LOCUS_CATEGORIES.includes(occurrence.category as typeof LOCUS_CATEGORIES[number])
          && !elided.has(occurrence.evidenceId)
          && material.failure.citations.some(({ artifactId, range }) =>
            artifactId === occurrence.sourceId
            && occurrence.range.utf16.start >= range.utf16.start
            && occurrence.range.utf16.end <= range.utf16.end)
          ? [occurrence.evidenceId] : []);
      const commandEvidenceIds = context.evidenceAccess.records.flatMap(({ occurrence, status }) =>
          occurrence.sourceId === material.failure.sourceId
            && occurrence.category === "command"
            && (status === "visible" || status === "verified-retrievable")
            ? [occurrence.evidenceId] : []);
      const evidenceIds = unique([...direct, ...nestedLocators, ...commandEvidenceIds]);
      const status = direct.length > 0 || nestedLocators.length > 0
        ? "satisfied" : commandEvidenceIds.length > 0 ? "partial" : "absent";
      return record(
        material,
        status,
        evidenceIds,
        status === "satisfied"
          ? ["bounded-failure-locus"]
          : status === "partial" ? ["source-command-locus"] : ["failure-locus-unavailable"],
      );
    });
    const locations = unique([
      ...failures.flatMap(({ evidenceIds }) =>
        evidenceIds.flatMap((id) => {
          const content = evidenceContent.get(id);
          return content === undefined ? [] : [content];
        })),
    ]).slice(0, 32);
    return {
      failures,
      locations,
      provenanceIds: provenanceForRecords(context, failures),
    };
  },
} satisfies EvidenceCoverageFactProvider);
