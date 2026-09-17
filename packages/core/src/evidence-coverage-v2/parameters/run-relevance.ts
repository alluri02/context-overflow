import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const runRelevanceParameter = Object.freeze({
  id: "run_relevance",
  label: "Freshness and run relevance",
  definition: "Evidence belongs to the failure occurrence and revision being investigated rather than merely being the newest available material.",
  profiles: {
    "ci-failure": { weight: 5, applicability: "required" },
    "bug-fix": { weight: 5, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    const fact = assessment.facts.runRelevance;
    const revisionIdentified = fact.runIdentity?.sha !== null
      || fact.runIdentity?.ref !== null;
    const status = fact.revisionStatus === "incompatible" ? "conflicting"
      : fact.failureSetBound && revisionIdentified
        && fact.revisionStatus === "compatible" ? "satisfied"
        : fact.failureSetBound || fact.runIdentity !== null ? "partial" : "absent";
    return evaluateVerifiedParameter(assessment, {
      id: "run_relevance",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["visible-evidence", "verified-retrieval", "run-revision"]],
      finding: status === "satisfied"
        ? "Verified run and revision identity ties the combined failure set to the target occurrence."
        : status === "partial"
          ? "The failure occurrence is bounded, but its run or revision identity is incomplete."
          : status === "conflicting"
            ? "Verified run or revision identity conflicts with the target investigation."
            : "The evidence cannot be tied to the target failure occurrence.",
      nextAction: status === "satisfied" ? null
        : "Supply the target run/job identity and relevant failing revision.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
