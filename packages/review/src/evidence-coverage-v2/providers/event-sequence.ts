import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { matchingFailureEvidence, provenanceForRecords, record } from "./support.js";

export const eventSequenceFactProvider = Object.freeze({
  id: "event_sequence",
  derive(context) {
    let orderedEventCount = 0;
    const failures = context.failureSet.failures.map((material) => {
      const failureEvidence = new Set(material.failure.evidenceIds);
      const records = context.evidenceAccess.records
        .filter(({ occurrence, status }) =>
          failureEvidence.has(occurrence.evidenceId)
          && (status === "visible" || status === "verified-retrievable"))
        .sort((left, right) =>
          left.occurrence.range.utf16.start - right.occurrence.range.utf16.start);
      const evidenceIds = records.map(({ occurrence }) => occurrence.evidenceId);
      orderedEventCount += records.length;
      const categories = new Set(records.map(({ occurrence }) => occurrence.category));
      const hasCausalFacts = material.failure.nestedCauses.length > 0
        || material.failure.messages.some((message) =>
          /\b(?:caused by|root cause|inner exception|because)\b/i.test(message)
          || /\berror\s+[A-Z]{1,8}\d+\b/.test(message));
      const hasObserved = records.some(({ occurrence }) =>
        occurrence.category === "error-message"
        || occurrence.category === "exception-type"
        || occurrence.category === "failing-test");
      const hasLocation = categories.has("stack-frame");
      const selfContainedCause = material.failure.messages.some((message) =>
        /\berror\s+[A-Z]{1,8}\d+\b/.test(message));
      const causalTexts = material.failure.nestedCauses
        .flatMap(({ type, message }) => [type, message]);
      const matchedCausal = selfContainedCause
        ? material.accessibleEvidenceIds
        : matchingFailureEvidence(context, material.failure, causalTexts).accessible;
      const hasCausal = hasCausalFacts && matchedCausal.length > 0;
      const status = hasObserved
        && ((records.length >= 2 && (hasLocation || hasCausal)) || selfContainedCause)
        ? "satisfied" : hasObserved ? "partial" : "absent";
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
