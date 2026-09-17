import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { unique } from "./support.js";

export const evidenceCompletenessFactProvider = Object.freeze({
  id: "evidence_completeness",
  derive(context) {
    const projection = context.input.optimization.originalAnalysis.projection;
    const failureSourceIds = new Set(
      context.failureSet.failures.map(({ failure }) => failure.sourceId),
    );
    const relevant = projection?.completeness.sources
      .filter(({ sourceId }) => failureSourceIds.has(sourceId)) ?? [];
    const criticalOmissions: string[] = [];
    const noncriticalOmissions: string[] = [];
    if (context.failureSet.failures.length === 0) {
      criticalOmissions.push("No material diagnostic failure is available.");
    }
    for (const source of relevant) {
      if (source.status === "complete") continue;
      const sourceFailures = context.failureSet.failures
        .filter(({ failure }) => failure.sourceId === source.sourceId);
      const hasConcreteFailure = sourceFailures.every(
        ({ accessibleEvidenceIds }) => accessibleEvidenceIds.length > 0,
      );
      const description = source.missingBlocks[0]
        ?? `Diagnostic completeness is ${source.status} for ${source.sourceId}.`;
      if (hasConcreteFailure) noncriticalOmissions.push(description);
      else criticalOmissions.push(description);
    }
    const evidenceIds = context.failureSet.failures
      .flatMap(({ accessibleEvidenceIds }) => accessibleEvidenceIds);
    return {
      criticalOmissions: unique(criticalOmissions).slice(0, 32),
      noncriticalOmissions: unique(noncriticalOmissions).slice(0, 32),
      conflict: false,
      provenanceIds: context.provenanceIdsForEvidence(evidenceIds),
    };
  },
} satisfies EvidenceCoverageFactProvider);
