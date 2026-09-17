import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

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
