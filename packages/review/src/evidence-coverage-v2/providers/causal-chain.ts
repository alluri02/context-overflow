import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import {
  accessibleEvidence,
  matchingFailureEvidence,
  provenanceForRecords,
  record,
  unique,
} from "./support.js";

export const causalChainFactProvider = Object.freeze({
  id: "causal_chain",
  derive(context) {
    let supportedLinkCount = 0;
    const failures = context.failureSet.failures.map((material) => {
      const explicitLinks = material.failure.nestedCauses.length;
      const textualCause = material.failure.messages.some((message) =>
        /\b(?:caused by|root cause|inner exception|because)\b/i.test(message));
      const selfContainedDiagnostic = material.failure.messages.some((message) =>
        /\berror\s+[A-Z]{1,8}\d+\b/.test(message));
      const symptomOnly = material.failure.assertions.length > 0;
      const causalTexts = material.failure.nestedCauses
        .flatMap(({ type, message }) => [type, message]);
      const matched = selfContainedDiagnostic
        ? {
            all: material.failure.evidenceIds,
            accessible: accessibleEvidence(context, material.failure),
          }
        : matchingFailureEvidence(context, material.failure, causalTexts);
      const evidenceIds = unique(
        explicitLinks > 0 || selfContainedDiagnostic
          ? matched.accessible
          : textualCause || symptomOnly ? material.accessibleEvidenceIds : [],
      );
      const status = explicitLinks > 0 || selfContainedDiagnostic
        ? matched.all.length > 0 && matched.accessible.length === matched.all.length
          ? "satisfied"
          : matched.accessible.length > 0 ? "partial" : "absent"
        : textualCause || symptomOnly
          ? material.accessibleEvidenceIds.length > 0 ? "partial" : "absent"
          : "absent";
      supportedLinkCount += status === "satisfied"
        ? Math.max(1, explicitLinks)
        : 0;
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
