import { bugFixFacts, ciFacts, failedGate, isUsable, statusFor } from "./logic.js";
import { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const causalChainParameter = Object.freeze({
  id: "causal_chain",
  label: "Causal evidence",
  definition: "Evidence connects the final symptom to the underlying behavior or condition that caused it.",
  profiles: {
    "ci-failure": { weight: 30, applicability: "required" },
    "bug-fix": { weight: 20, applicability: "required" },
  },
  mandatoryGates: {
    "ci-failure": [{
      id: "requested-root-cause-supported",
      evaluate: (assessment) => {
        const facts = ciFacts(assessment);
        return !facts.rootCauseRequested
          || (facts.causalEvidenceSupportsRootCause && isUsable(statusFor(assessment, "causal_chain")))
          ? null
          : failedGate(
            "requested-root-cause-supported",
            "Requested root cause",
            "A root cause was requested, but no causal evidence supports one.",
            "Supply the underlying diagnostic evidence or limit the requested outcome to failure identification.",
          );
      },
    }],
    "bug-fix": [{
      id: "causal-connection-supported",
      evaluate: (assessment) => bugFixFacts(assessment).causalConnectionSupported
        && isUsable(statusFor(assessment, "causal_chain"))
        ? null
        : failedGate(
          "causal-connection-supported",
          "Causal connection",
          "The causal connection to the suspected code is unsupported.",
          "Supply evidence connecting the final symptom to the behavior or condition in the suspected code.",
        ),
    }],
  },
  evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
