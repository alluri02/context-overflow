import { ciFacts, failedGate, isUsable, statusFor } from "./logic.js";
import { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const taskIntentParameter = Object.freeze({
  id: "task_intent",
  label: "Task intent and scope",
  definition: "The requested investigation or change, target failure, and desired outcome are clear.",
  profiles: {
    "ci-failure": { weight: 5, applicability: "required" },
    "bug-fix": { weight: 5, applicability: "required" },
  },
  mandatoryGates: {
    "ci-failure": [{
      id: "target-investigation-identified",
      evaluate: (assessment) => {
        const facts = ciFacts(assessment);
        return facts.targetInvestigationIdentified
          && isUsable(statusFor(assessment, "task_intent"))
          && isUsable(statusFor(assessment, "run_relevance"))
          ? null
          : failedGate(
            "target-investigation-identified",
            "Target investigation",
            "The target run or requested investigation cannot be identified.",
            "Name the failing run and the investigation or explanation requested.",
          );
      },
    }],
  },
  evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
