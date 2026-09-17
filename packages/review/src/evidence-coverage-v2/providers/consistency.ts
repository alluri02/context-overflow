import type { EvidenceCoverageFactProvider } from "../provider-registry.js";

export const evidenceConsistencyFactProvider = Object.freeze({
  id: "evidence_consistency",
  derive(context) {
    const projection = context.input.optimization.originalAnalysis.projection;
    const declarations = projection?.contradictions.declarations ?? [];
    const conflicts = context.input.optimization.conflictFindings.map((finding) => {
      const citedDeclarations = declarations.filter((declaration) =>
        finding.citations.some((citation) =>
          citation.artifactId === declaration.citation.artifactId
          && citation.range.utf16.start <= declaration.citation.range.utf16.start
          && citation.range.utf16.end >= declaration.citation.range.utf16.end));
      const runIds = new Set(citedDeclarations.map(({ runId }) => runId));
      const outcomes = new Set(citedDeclarations.map(({ outcome }) => outcome));
      const confirmed = citedDeclarations.length > 1
        && runIds.size === 1 && !runIds.has(null) && outcomes.size > 1;
      return {
        description: finding.suggestedNextEvidence[0] ?? finding.findingId,
        critical: finding.evidenceCoverage === "present",
        state: confirmed ? "confirmed" as const : "possible" as const,
      };
    });
    for (const comparison of context.input.optimization.originalAnalysis
      .authorizedSourceComparisons ?? []) {
      if (comparison.status === "equal") continue;
      conflicts.push({
        description: comparison.status === "mismatch"
          ? `Captured source ${comparison.captured.sourceId} differs from the authorized current source.`
          : `Source comparison for ${comparison.captured.sourceId} is unavailable or inconclusive.`,
        critical: comparison.status === "mismatch",
        state: comparison.status === "mismatch" ? "confirmed" : "possible",
      });
    }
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
