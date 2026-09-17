import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";
import type { EvidenceCoverageV2PipelineParameterContext } from "./pipeline.js";

const OBSERVED_FAILURE_CATEGORIES = [
  "error-message",
  "exception-type",
  "failing-test",
] as const;

export function deriveObservedFailureFact(context: EvidenceCoverageV2PipelineParameterContext) {
  const evidenceIds = context.evidenceIds(OBSERVED_FAILURE_CATEGORIES);
  const diagnosticSources = context.optimization.originalAnalysis.projection?.diagnostics.sources ?? [];
  return {
    completeSignal: evidenceIds.length > 0
      && diagnosticSources.length > 0
      && diagnosticSources.every(({ complete }) => complete),
    conflict: false,
    provenanceIds: context.provenanceIdsForEvidence(evidenceIds).slice(0, 16),
  };
}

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
    const status = fact.conflict ? "conflicting"
      : fact.provenanceIds.length === 0 ? "absent"
        : fact.completeSignal ? "satisfied" : "partial";
    return evaluateVerifiedParameter(assessment, {
      id: "observed_failure",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["visible-evidence", "verified-retrieval"]],
      finding: status === "satisfied"
        ? "A complete concrete failure signal is verified in the available evidence."
        : status === "partial"
          ? "A failure signal is verified, but an important part of it is incomplete."
          : status === "conflicting"
            ? "Verified evidence contains conflicting failure signals."
            : "No concrete failure signal is verified.",
      nextAction: status === "satisfied" ? null
        : "Supply the exact failing test, exception, assertion, compiler error, timeout, exit code, crash, or incorrect result.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
