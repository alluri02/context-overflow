import type { EvidenceCoverageFactProvider } from "../provider-registry.js";

export const runRelevanceFactProvider = Object.freeze({
  id: "run_relevance",
  derive(context) {
    const evidenceIds = context.failureSet.failures
      .flatMap(({ accessibleEvidenceIds }) => accessibleEvidenceIds);
    return {
      runIdentity: context.runIdentity,
      failureSetPresent: context.failureSet.includedFailureCount > 0,
      failureSetBound: context.failureSet.includedFailureCount > 0
        && context.failureSet.excludedFailureCount === 0,
      revisionStatus: context.revisionStatus,
      provenanceIds: [
        ...(context.provenance.some(({ id }) => id === "run-revision")
          ? ["run-revision"] : []),
        ...context.provenanceIdsForEvidence(evidenceIds),
      ].slice(0, 16),
    };
  },
} satisfies EvidenceCoverageFactProvider);
