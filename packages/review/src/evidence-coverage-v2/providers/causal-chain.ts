import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { provenanceForRecords, record, unique } from "./support.js";

export const causalChainFactProvider = Object.freeze({
  id: "causal_chain",
  derive(context) {
    let supportedLinkCount = 0;
    const failures = context.failureSet.failures.map((material) => {
      const accessible = new Set(material.accessibleEvidenceIds);
      const signals = material.failure.causalSignals.map((signal) => ({
        ...signal,
        accessibleEvidenceIds: signal.evidenceIds.filter((id) => accessible.has(id)),
      }));
      const completeSignals = signals.filter((signal) =>
        signal.accessibleEvidenceIds.length === signal.evidenceIds.length);
      const accessibleSignals = signals.filter((signal) =>
        signal.accessibleEvidenceIds.length > 0);
      const fullSignals = signals.filter(({ kind }) => kind !== "assertion-symptom");
      const completeFullSignals = completeSignals.filter(({ kind }) =>
        kind !== "assertion-symptom");
      const evidenceIds = unique(accessibleSignals.flatMap((signal) =>
        signal.accessibleEvidenceIds));
      supportedLinkCount += completeFullSignals.length;
      const status = fullSignals.length > 0
        ? completeFullSignals.length === fullSignals.length ? "satisfied"
          : accessibleSignals.length > 0 ? "partial" : "absent"
        : accessibleSignals.some(({ kind }) => kind === "assertion-symptom")
          ? "partial" : "absent";
      return record(
        material,
        status,
        evidenceIds,
        status === "satisfied"
          ? ["causal-links-accessible"]
          : status === "partial"
            ? ["causal-links-partially-accessible"]
            : ["causal-link-unavailable"],
      );
    });
    return {
      failures,
      supportedLinkCount,
      provenanceIds: provenanceForRecords(context, failures),
    };
  },
} satisfies EvidenceCoverageFactProvider);
