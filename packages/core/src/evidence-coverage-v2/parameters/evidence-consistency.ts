import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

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
    const confirmed = fact.conflicts.filter(({ state }) => state === "confirmed");
    const possible = fact.conflicts.filter(({ state }) => state === "possible");
    const status = confirmed.length > 0 ? "conflicting"
      : possible.length > 0 ? "partial" : "satisfied";
    return evaluateVerifiedParameter(assessment, {
      id: "evidence_consistency",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["visible-evidence", "verified-retrieval", "run-revision"]],
      finding: status === "satisfied"
        ? fact.conflicts.length === 0
          ? "No contradictory verified evidence is recorded."
          : `${fact.conflicts.length} evidence difference(s) are explicitly resolved.`
        : status === "partial"
          ? `${possible.length} possible conflict(s) could not be compared within the authorized scope.`
          : `${confirmed.length} confirmed conflict(s) remain unresolved.`,
      nextAction: status === "satisfied" ? null
        : "Identify the relevant run and revision, then resolve or explicitly separate the contradictory evidence.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
