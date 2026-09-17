import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";
import type { EvidenceCoverageV2PipelineParameterContext } from "./pipeline.js";

export function deriveEvidenceCompletenessFact(
  context: EvidenceCoverageV2PipelineParameterContext,
) {
  const allEvidenceIds = context.evidenceIds();
  const rootCauseRequested = /\b(?:why|cause|root cause|diagnos)/i
    .test(context.intake.request ?? "");
  const relevantFindings = context.optimization.gapFindings.filter((finding) =>
    !(context.envelope.routing.kind === "ci-failure"
      && finding.requirementId === "implicated-source"));
  const criticalFinding = (finding: typeof relevantFindings[number]) =>
    finding.evidenceCoverage === "absent"
    && (context.envelope.routing.kind === "bug-fix"
      || finding.detectorId === "CQ-03"
      || finding.requirementId === "failure-signal"
      || (finding.requirementId === "causal-chain" && rootCauseRequested));
  const criticalOmissions = [...new Set([
    ...(allEvidenceIds.length === 0
      ? ["No protected diagnostic evidence is available."]
      : []),
    ...relevantFindings
      .filter(criticalFinding)
      .map((finding) => finding.suggestedNextEvidence[0] ?? finding.findingId),
  ])].slice(0, 32);
  const noncriticalOmissions = [...new Set(
    relevantFindings
      .filter((finding) => !criticalFinding(finding)
        && finding.evidenceCoverage !== "present")
      .map((finding) => finding.suggestedNextEvidence[0] ?? finding.findingId),
  )].slice(0, 32);
  return {
    criticalOmissions,
    noncriticalOmissions,
    conflict: false,
    provenanceIds: [
      ...context.provenanceIdsForEvidence(allEvidenceIds),
      ...(context.runRevision === undefined ? [] : [context.runRevision.id]),
    ].slice(0, 16),
  };
}

export const evidenceCompletenessParameter = Object.freeze({
  id: "evidence_completeness",
  label: "Evidence completeness",
  definition: "Relevant evidence is not critically truncated, elided, rotated out, or omitted.",
  profiles: {
    "ci-failure": { weight: 10, applicability: "required" },
    "bug-fix": { weight: 8, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    const fact = assessment.facts.evidenceCompleteness;
    const status = fact.conflict ? "conflicting"
      : fact.criticalOmissions.length > 0 ? "absent"
        : fact.noncriticalOmissions.length > 0 ? "partial" : "satisfied";
    return evaluateVerifiedParameter(assessment, {
      id: "evidence_completeness",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["visible-evidence", "verified-retrieval", "run-revision"]],
      finding: status === "satisfied"
        ? "No critical or noncritical evidence omission is recorded in the verified facts."
        : status === "partial"
          ? `${fact.noncriticalOmissions.length} noncritical evidence omission(s) remain.`
          : status === "conflicting"
            ? "Verified completeness facts conflict."
            : `${fact.criticalOmissions.length} critical evidence omission(s) prevent a complete assessment.`,
      nextAction: status === "satisfied" ? null
        : "Supply the untruncated failure output or the specifically identified missing artifact.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
