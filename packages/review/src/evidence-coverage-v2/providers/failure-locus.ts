import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { accessibleEvidence, provenanceForRecords, record, unique } from "./support.js";

const LOCUS_CATEGORIES = [
  "stack-frame",
  "path",
  "line-number",
  "failing-test",
  "command",
] as const;
const SOURCE_LOCATOR = /(?:[A-Za-z0-9_.-]+\.[A-Za-z0-9]+[:(]\d+)|\bat\s+\S+/;

export const failureLocusFactProvider = Object.freeze({
  id: "failure_locus",
  derive(context) {
    const evidenceContent = new Map(
      context.input.optimization.noise.preparedContext.context.evidenceManifest
        .map(({ id, content }) => [id, content]),
    );
    const failures = context.failureSet.failures.map((material) => {
      const direct = accessibleEvidence(context, material.failure, LOCUS_CATEGORIES);
      const sameSource = context.evidenceAccess.records.flatMap(({ occurrence, status }) =>
        occurrence.sourceId === material.failure.sourceId
          && (status === "visible" || status === "verified-retrievable")
          && LOCUS_CATEGORIES.includes(occurrence.category as typeof LOCUS_CATEGORIES[number])
          ? [occurrence.evidenceId] : []);
      const evidenceIds = unique([...direct, ...sameSource]);
      const located = material.failure.frames.length > 0
        || material.failure.messages.some((message) => SOURCE_LOCATOR.test(message))
        || evidenceIds.length > 0
        || material.diagnosticSource.command !== null;
      return record(
        material,
        located ? "satisfied" : "absent",
        evidenceIds,
        located ? ["bounded-failure-locus"] : ["failure-locus-unavailable"],
      );
    });
    const locations = unique([
      ...context.failureSet.failures.flatMap(({ failure }) => failure.frames),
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
