import type { EvidenceCoverageFactProvider } from "../provider-registry.js";

export const evidenceConsistencyFactProvider = Object.freeze({
  id: "evidence_consistency",
  derive(context) {
    const findings = new Map(
      context.input.optimization.conflictFindings.map((finding) => [
        finding.findingId,
        finding,
      ]),
    );
    const conflicts = context.input.optimization.conflictEvaluations.flatMap((evaluation) => {
      if (evaluation.outcome === "not-detected" || evaluation.outcome === "not-applicable") {
        return [];
      }
      const matched = evaluation.findingIds.flatMap((id) => {
        const finding = findings.get(id);
        return finding === undefined ? [] : [finding];
      });
      if (matched.length > 0) {
        return matched.map((finding) => ({
          description: finding.suggestedNextEvidence[0] ?? finding.findingId,
          critical: finding.evidenceCoverage === "present",
          state: evaluation.outcome === "detected"
            ? "confirmed" as const : "possible" as const,
        }));
      }
      return evaluation.reasonCodes.every((code) =>
        code === "source-comparison-not-supplied") ? [] : [{
          description: evaluation.reasonCodes.join(", "),
          critical: false,
          state: "possible" as const,
        }];
    });
    const evidenceIds = context.failureSet.failures
      .flatMap(({ accessibleEvidenceIds }) => accessibleEvidenceIds);
    return {
      conflicts: conflicts.slice(0, 32),
      provenanceIds: [
        ...context.provenanceIdsForEvidence(evidenceIds),
        ...(context.provenance.some(({ id }) => id === "run-revision")
          ? ["run-revision"] : []),
      ].slice(0, 16),
    };
  },
} satisfies EvidenceCoverageFactProvider);
