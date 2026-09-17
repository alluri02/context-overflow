import {
  aggregateFailureCoverage,
  evaluateVerifiedParameter,
} from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const primaryFailurePointResolutionParameter = Object.freeze({
  id: "primary_failure_point_resolution",
  label: "Primary failure-point resolution",
  definition: "A primary failure point can be derived from supplied diagnostics and resolves uniquely to readable source or configuration at the relevant revision.",
  profiles: {
    "bug-fix": { weight: 18, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    if (assessment.facts.workflow !== "bug-fix") {
      throw new Error("Primary failure-point resolution requires bug-fix verified facts.");
    }
    const fact = assessment.facts.primaryFailurePoint;
    const status = aggregateFailureCoverage(fact.failures);
    return evaluateVerifiedParameter(assessment, {
      id: "primary_failure_point_resolution",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [
        ["visible-evidence", "verified-retrieval"],
        ["authorized-source-resolution"],
      ],
      finding: status === "satisfied"
        ? "Every material failure resolves uniquely to readable, inspectable source at the relevant revision."
        : status === "partial"
          ? "The primary failure point resolves uniquely, but part of the bounded source resolution is incomplete."
          : status === "conflicting"
            ? "The derived failure point or its source revision conflicts with verified facts."
            : "The primary failure point is absent, ambiguous, unresolved, unreadable, uninspectable, or revision-unverified.",
      nextAction: status === "satisfied" ? null
        : "Resolve the diagnostic change point uniquely within authorized scope and verify readable source at the failing revision.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
