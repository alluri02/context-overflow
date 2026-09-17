import { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const runRelevanceParameter = Object.freeze({
  id: "run_relevance",
  label: "Freshness and run relevance",
  definition: "Evidence belongs to the failure occurrence and revision being investigated rather than merely being the newest available material.",
  profiles: {
    "ci-failure": { weight: 5, applicability: "required" },
    "bug-fix": { weight: 5, applicability: "required" },
  },
  mandatoryGates: {},
  evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
