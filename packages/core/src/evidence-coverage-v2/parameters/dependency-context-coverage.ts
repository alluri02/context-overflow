import { bugFixFacts, failedGate } from "./logic.js";
import { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const dependencyContextCoverageParameter = Object.freeze({
  id: "dependency_context_coverage",
  label: "Relevant dependency-context coverage",
  definition: "The directly relevant callers, callees, types, interfaces, configuration, schemas, or other dependencies needed for the bounded change are accessible.",
  profiles: {
    "bug-fix": { weight: 12, applicability: "required" },
  },
  mandatoryGates: {
    "bug-fix": [{
      id: "critical-dependencies-available",
      evaluate: (assessment) => bugFixFacts(assessment).dependencyAvailability !== "critical-missing"
        ? null
        : failedGate(
          "critical-dependencies-available",
          "Critical dependency context",
          "A critical dependency required to understand the change is unavailable.",
          "Provide authorized access to the directly relevant missing dependency.",
        ),
    }],
  },
  evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
