import { aggregateFailureCoverage, evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const observedFailureParameter = Object.freeze({
  id: "observed_failure",
  label: "Observed failure signal",
  definition: "An exact failing test, exception, assertion, compiler error, timeout, exit code, crash, or incorrect result is available.",
  profiles: {
    "ci-failure": { weight: 20, applicability: "required" },
    "bug-fix": { weight: 10, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    const fact = assessment.facts.observedFailure;
    const status = aggregateFailureCoverage(fact.failures);
    return evaluateVerifiedParameter(assessment, {
      id: "observed_failure",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["visible-evidence", "verified-retrieval"]],
      finding: status === "satisfied"
        ? `Concrete failure signals are verified for all ${fact.failures.length} material failure(s).`
        : status === "partial"
          ? "Concrete failure evidence covers only part of the combined material failure set."
          : status === "conflicting"
            ? "Verified evidence contains conflicting failure signals."
            : "No concrete failure signal is verified.",
      nextAction: status === "satisfied" ? null
        : "Supply the exact failing test, exception, assertion, compiler error, timeout, exit code, crash, or incorrect result.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
