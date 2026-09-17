import { ciFacts, failedGate, isUsable, statusFor } from "./logic.js";
import { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const failureLocusParameter = Object.freeze({
  id: "failure_locus",
  label: "Failure locus",
  definition: "The failed workflow, job, step, command, test, component, stack frame, function, or code area is identifiable.",
  profiles: {
    "ci-failure": { weight: 15, applicability: "required" },
    "bug-fix": { weight: 10, applicability: "required" },
  },
  mandatoryGates: {
    "ci-failure": [{
      id: "failure-locus-identified",
      evaluate: (assessment) => ciFacts(assessment).failureLocusIdentified
        && isUsable(statusFor(assessment, "failure_locus"))
        ? null
        : failedGate(
          "failure-locus-identified",
          "Failure locus",
          "The failed job, step, command, test, or component cannot be identified.",
          "Supply the workflow, job, step, command, test, or component where the failure surfaced.",
        ),
    }],
  },
  evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
