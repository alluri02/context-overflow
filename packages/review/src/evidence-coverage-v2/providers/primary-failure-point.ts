import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { provenanceForRecords, record } from "./support.js";

export const primaryFailurePointFactProvider = Object.freeze({
  id: "primary_failure_point_resolution",
  derive(context) {
    const failures = context.failureSet.failures.map((material) => {
      const resolution = context.sourceResolutions.get(material.failure.failureId);
      const evidenceIds = material.accessibleEvidenceIds;
      if (resolution === undefined) {
        return record(material, "absent", evidenceIds, ["source-resolver-unavailable"]);
      }
      if (resolution.revisionStatus === "incompatible") {
        return record(material, "conflicting", evidenceIds, ["source-revision-incompatible"]);
      }
      if (resolution.candidates !== 1 || !resolution.readable || !resolution.inspectable
        || resolution.revisionStatus === "unknown"
        || resolution.revisionStatus === "unverifiable") {
        return record(material, "absent", evidenceIds, ["source-resolution-unverified"]);
      }
      return record(
        material,
        resolution.resolutionComplete ? "satisfied" : "partial",
        evidenceIds,
        [resolution.resolutionComplete
          ? "source-resolution-complete" : "source-resolution-partial"],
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
        ...provenanceForRecords(context, failures),
        ...sourceProvenanceIds,
      ].slice(0, 16),
    };
  },
} satisfies EvidenceCoverageFactProvider);
