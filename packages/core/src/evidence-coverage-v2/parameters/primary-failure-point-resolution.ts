import {
  aggregateFailureCoverage,
  evaluateVerifiedParameter,
} from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const primaryFailurePointResolutionParameter = Object.freeze({
  id: "primary_failure_point_resolution",
  label: "Primary failure-point resolution",
  definition: "A primary failure point can be derived from supplied diagnostics and resolves uniquely to an explicitly supplied source or an existing artifact in the authorized workspace.",
  profiles: {
    "bug-fix": { weight: 30, applicability: "required" },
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
      requiredSupport: [["authorized-source-resolution"]],
      finding: status === "satisfied"
        ? "Every material failure resolves uniquely to a supplied source or an existing artifact in the authorized workspace."
        : status === "partial"
          ? "Only part of the material failure set resolves to a unique existing source or configuration artifact."
          : status === "conflicting"
            ? "The derived primary failure points resolve to incompatible source artifacts."
            : "The primary failure point is absent, ambiguous, or unresolved in the supplied sources and authorized workspace.",
      nextAction: status === "satisfied" ? null
        : "Resolve every diagnostic change point uniquely to a supplied source or an existing artifact in the authorized workspace.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
