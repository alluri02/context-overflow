import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { accessibleEvidence, provenanceForRecords, record } from "./support.js";

const FAILURE_SIGNAL_CATEGORIES = [
  "error-message",
  "exception-type",
  "failing-test",
] as const;

export const observedFailureFactProvider = Object.freeze({
  id: "observed_failure",
  derive(context) {
    const failures = context.failureSet.failures.map((material) => {
      const evidenceIds = accessibleEvidence(
        context,
        material.failure,
        FAILURE_SIGNAL_CATEGORIES,
      );
      if (evidenceIds.length > 0) {
        return record(material, "satisfied", evidenceIds, ["concrete-failure-signal"]);
      }
      if (material.diagnosticSource.exitCode !== null) {
        return record(material, "partial", [], ["generic-terminal-failure"]);
      }
      return record(material, "absent", [], ["failure-signal-unavailable"]);
    });
    return {
      failures,
      provenanceIds: provenanceForRecords(context, failures),
    };
  },
} satisfies EvidenceCoverageFactProvider);
