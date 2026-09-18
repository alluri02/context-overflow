import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { provenanceForRecords, record } from "./support.js";

export const primaryFailurePointFactProvider = Object.freeze({
  id: "primary_failure_point_resolution",
  derive(context) {
    const failures = context.failureSet.failures.map((material) => {
      const resolution = context.sourceResolutions.get(material.failure.failureId);
      if (resolution === undefined) {
        return record(material, "absent", [], ["source-resolver-unavailable"]);
      }
      const accessible = new Set(material.accessibleEvidenceIds);
      const evidenceIds = resolution.diagnosticEvidenceIds.filter((id) =>
        accessible.has(id));
      if (resolution.candidates !== 1 || !resolution.exists || evidenceIds.length === 0) {
        return record(material, "absent", evidenceIds, ["source-resolution-unverified"]);
      }
      return record(
        material,
        "satisfied",
        evidenceIds,
        ["source-resolution-complete"],
      );
    });
    const sourceProvenanceIds = failures.flatMap(({ failureId }) => {
      const id = context.sourceProvenanceIdByFailureId.get(failureId);
      return id === undefined ? [] : [id];
    });
    const derivedEvidenceIds = [...new Set(
      failures.flatMap(({ evidenceIds }) => evidenceIds),
    )].slice(0, 16);
    return {
      failures,
      derivedEvidenceIds,
      provenanceIds: [
        ...sourceProvenanceIds,
        ...provenanceForRecords(context, failures),
      ].slice(0, 16),
    };
  },
} satisfies EvidenceCoverageFactProvider);
