import { ciFacts, failedGate, isUsable, statusFor } from "./logic.js";
import { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const evidenceCompletenessParameter = Object.freeze({
  id: "evidence_completeness",
  label: "Evidence completeness",
  definition: "Relevant evidence is not critically truncated, elided, rotated out, or omitted.",
  profiles: {
    "ci-failure": { weight: 10, applicability: "required" },
    "bug-fix": { weight: 8, applicability: "required" },
  },
  mandatoryGates: {
    "ci-failure": [{
      id: "critical-evidence-complete",
      evaluate: (assessment) => ciFacts(assessment).criticalEvidenceComplete
        && isUsable(statusFor(assessment, "evidence_completeness"))
        ? null
        : failedGate(
          "critical-evidence-complete",
          "Critical evidence completeness",
          "Critical evidence is truncated or missing.",
          "Supply the untruncated failure output or the named missing artifact.",
        ),
    }],
  },
  evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
