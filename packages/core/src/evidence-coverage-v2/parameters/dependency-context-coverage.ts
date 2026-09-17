import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const dependencyContextCoverageParameter = Object.freeze({
  id: "dependency_context_coverage",
  label: "Relevant dependency-context coverage",
  definition: "The directly relevant callers, callees, types, interfaces, configuration, schemas, or other dependencies needed for the bounded change are accessible.",
  profiles: {
    "bug-fix": { weight: 12, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    if (assessment.facts.workflow !== "bug-fix") {
      throw new Error("Dependency-context coverage requires bug-fix verified facts.");
    }
    const fact = assessment.facts.dependencyContext;
    const status = fact.availability === null || fact.availability === "critical-missing"
      ? "absent"
      : fact.availability === "available" ? "satisfied" : "partial";
    return evaluateVerifiedParameter(assessment, {
      id: "dependency_context_coverage",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["authorized-dependency-resolution"]],
      finding: status === "satisfied"
        ? "The directly relevant dependency context is verified accessible."
        : status === "partial"
          ? "Some directly relevant dependency context is unavailable, but no critical dependency is missing."
          : "A critical dependency is unavailable or dependency context was not verified.",
      nextAction: status === "satisfied" ? null
        : "Provide authorized access to the directly relevant missing dependency context.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
