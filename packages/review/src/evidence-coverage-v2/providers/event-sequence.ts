import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { elidedStackFrameIds, provenanceForRecords, record } from "./support.js";

export const eventSequenceFactProvider = Object.freeze({
  id: "event_sequence",
  derive(context) {
    let orderedEventCount = 0;
    const elided = elidedStackFrameIds(context);
    const failures = context.failureSet.failures.map((material) => {
      const failureEvidence = new Set(material.failure.evidenceIds);
      const records = context.evidenceAccess.records
        .filter(({ occurrence, status }) =>
          failureEvidence.has(occurrence.evidenceId)
          && !elided.has(occurrence.evidenceId)
          && (status === "visible" || status === "verified-retrievable"))
        .sort((left, right) =>
          left.occurrence.range.utf16.start - right.occurrence.range.utf16.start);
      const evidenceIds = records.map(({ occurrence }) => occurrence.evidenceId);
      orderedEventCount += records.length;
      const categories = new Set(records.map(({ occurrence }) => occurrence.category));
      const causalEvidenceIds = new Set(
        material.failure.causalSignals.flatMap((signal) => signal.evidenceIds),
      );
      const hasObserved = records.some(({ occurrence }) =>
        occurrence.category === "error-message"
        || occurrence.category === "exception-type"
        || occurrence.category === "failing-test");
      const hasLocation = categories.has("stack-frame");
      const hasCausal = records.some(({ occurrence }) =>
        causalEvidenceIds.has(occurrence.evidenceId));
      const selfContainedCause = material.failure.causalSignals.some((signal) =>
        signal.kind === "compiler-diagnostic" || signal.kind === "infrastructure-cause")
        && hasCausal;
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
