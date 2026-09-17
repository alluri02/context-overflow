import { bugFixFacts, ciFacts, failedGate, isUsable, statusFor } from "./logic.js";
import { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const observedFailureParameter = Object.freeze({
  id: "observed_failure",
  label: "Observed failure signal",
  definition: "An exact failing test, exception, assertion, compiler error, timeout, exit code, crash, or incorrect result is available.",
  profiles: {
    "ci-failure": { weight: 20, applicability: "required" },
    "bug-fix": { weight: 10, applicability: "required" },
  },
  mandatoryGates: {
    "ci-failure": [{
      id: "concrete-failure-present",
      evaluate: (assessment) => ciFacts(assessment).concreteFailurePresent
        && isUsable(statusFor(assessment, "observed_failure"))
        ? null
        : failedGate(
          "concrete-failure-present",
          "Concrete failure signal",
          "No concrete failure signal is present.",
          "Supply the exact failing test, exception, assertion, compiler error, timeout, exit code, crash, or incorrect result.",
        ),
    }],
    "bug-fix": [{
      id: "observed-failure-present",
      evaluate: (assessment) => bugFixFacts(assessment).observedFailurePresent
        && isUsable(statusFor(assessment, "observed_failure"))
        ? null
        : failedGate(
          "observed-failure-present",
          "Observed failure",
          "No observed failure is present.",
          "Supply the exact diagnostic output that records the failure.",
        ),
    }],
  },
  evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
