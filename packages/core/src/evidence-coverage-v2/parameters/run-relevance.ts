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
    const status = fact.revisionStatus === "incompatible" ? "conflicting"
      : fact.failureSetBound ? "satisfied"
        : fact.failureSetPresent || fact.runIdentity !== null ? "partial" : "absent";
    return evaluateVerifiedParameter(assessment, {
      id: "run_relevance",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["visible-evidence", "verified-retrieval", "run-revision"]],
      finding: status === "satisfied"
        ? "The complete material failure set is bound to one coherent diagnostic context."
        : status === "partial"
          ? fact.runIdentity !== null
            ? "Some run identity is available, but the complete material failure set is not bounded."
            : "Some material failures are available, but the complete reported failure set was not parsed."
          : status === "conflicting"
            ? "Upstream analysis reports stale or incompatible evidence."
            : "The evidence cannot be tied to the target failure occurrence.",
      nextAction: status === "satisfied" ? null
        : "Supply one coherent diagnostic context covering all material failures.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
