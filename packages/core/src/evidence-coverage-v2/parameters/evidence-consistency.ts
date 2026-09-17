import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";
import type { EvidenceCoverageV2PipelineParameterContext } from "./pipeline.js";

export function deriveEvidenceConsistencyFact(
  context: EvidenceCoverageV2PipelineParameterContext,
) {
  const allEvidenceIds = context.evidenceIds();
  return {
    conflicts: [
      ...(allEvidenceIds.length === 0 ? [{
        description: "Evidence consistency cannot be verified without protected diagnostic evidence.",
        critical: false,
        resolved: false,
      }] : []),
      ...context.optimization.conflictFindings.map((finding) => ({
        description: finding.suggestedNextEvidence[0] ?? finding.findingId,
        critical: finding.evidenceCoverage === "present",
        resolved: false,
      })),
    ].slice(0, 32),
    provenanceIds: [
      ...context.provenanceIdsForEvidence(allEvidenceIds),
      ...(context.runRevision === undefined ? [] : [context.runRevision.id]),
    ].slice(0, 16),
  };
}

export const evidenceConsistencyParameter = Object.freeze({
  id: "evidence_consistency",
  label: "Conflict check",
  definition: "Contradictory runs, versions, outcomes, sources, or failure declarations are resolved or explicitly reported.",
  profiles: {
    "ci-failure": { weight: 5, applicability: "required" },
    "bug-fix": { weight: 5, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    const fact = assessment.facts.evidenceConsistency;
    const unresolved = fact.conflicts.filter(({ resolved }) => !resolved);
    const status = unresolved.length > 0 ? "conflicting" : "satisfied";
    return evaluateVerifiedParameter(assessment, {
      id: "evidence_consistency",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["visible-evidence", "verified-retrieval", "run-revision"]],
      finding: status === "satisfied"
        ? fact.conflicts.length === 0
          ? "No contradictory verified evidence is recorded."
          : `${fact.conflicts.length} verified conflict(s) are explicitly resolved.`
        : `${unresolved.length} verified conflict(s) remain unresolved.`,
      nextAction: status === "satisfied" ? null
        : "Identify the relevant run and revision, then resolve or explicitly separate the contradictory evidence.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
