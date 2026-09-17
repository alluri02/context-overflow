import { ciFacts, failedGate, isUsable, statusFor } from "./logic.js";
import { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const eventSequenceParameter = Object.freeze({
  id: "event_sequence",
  label: "Chronological integrity",
  definition: "The sequence leading to the failure can be reconstructed using source order, run/job identifiers, timestamps, trace information, and causal markers.",
  profiles: {
    "ci-failure": { weight: 10, applicability: "required" },
    "bug-fix": { weight: 7, applicability: "required" },
  },
  mandatoryGates: {
    "ci-failure": [{
      id: "failure-sequence-reconstructable",
      evaluate: (assessment) => ciFacts(assessment).failureSequenceReconstructable
        && isUsable(statusFor(assessment, "event_sequence"))
        ? null
        : failedGate(
          "failure-sequence-reconstructable",
          "Failure sequence",
          "The failure sequence cannot be reconstructed sufficiently.",
          "Supply source ordering, run/job identifiers, step boundaries, trace IDs, timestamps, or causal markers needed to reconstruct the failure.",
        ),
    }],
  },
  evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
