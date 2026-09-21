import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { unique } from "./support.js";

export const evidenceCompletenessFactProvider = Object.freeze({
  id: "evidence_completeness",
  derive(context) {
    const failureIds = new Set(
      context.failureSet.failures.map(({ failure }) => failure.failureId),
    );
    const criticalOmissions: string[] = [];
    const noncriticalOmissions: string[] = [];
    if (context.failureSet.failures.length === 0) {
      criticalOmissions.push("No material diagnostic failure is available.");
    }
    for (const finding of context.input.optimization.gapFindings) {
      if (finding.failure !== null && !failureIds.has(finding.failure.failureId)) continue;
      if (finding.evidenceCoverage !== "absent" && finding.evidenceCoverage !== "partial") {
        continue;
      }
      const description = finding.suggestedNextEvidence[0]
        ?? finding.requirementId
        ?? finding.factKind
        ?? finding.findingId;
      const resolvedPrimarySource =
        context.input.envelope.routing.kind === "bug-fix"
        && finding.requirementId === "implicated-source"
        && finding.failure !== null
        && context.sourceResolutions.get(finding.failure.failureId)?.exists === true;
      if (resolvedPrimarySource) continue;
      const selfContainedCause = finding.requirementId === "causal-chain"
        && finding.failure !== null
        && context.failureSet.failures.some(({ failure }) =>
          failure.failureId === finding.failure?.failureId
          && failure.causalSignals.some(({ kind }) =>
            kind === "nested-cause"
            || kind === "compiler-diagnostic"
            || kind === "infrastructure-cause"));
      if (selfContainedCause) continue;
      const criticalRequirement = finding.requirementId === "failure-signal"
        || finding.requirementId === "causal-chain"
        || (context.input.envelope.routing.kind === "bug-fix"
          && finding.requirementId === "implicated-source");
      if (criticalRequirement && finding.evidenceCoverage === "absent") {
        criticalOmissions.push(description);
      } else {
        noncriticalOmissions.push(description);
      }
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
