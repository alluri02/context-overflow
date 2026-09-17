import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";
import type { EvidenceCoverageV2PipelineParameterContext } from "./pipeline.js";

const CAUSAL_EVIDENCE_CATEGORIES = [
  "exception-type",
  "stack-frame",
  "error-message",
] as const;

export function deriveCausalChainFact(context: EvidenceCoverageV2PipelineParameterContext) {
  const failures = context.optimization.originalAnalysis.projection?.diagnostics.sources
    .flatMap(({ failures: values }) => values) ?? [];
  const evidenceIds = context.evidenceIds(CAUSAL_EVIDENCE_CATEGORIES);
  return {
    supportedLinkCount: failures.reduce(
      (sum, failure) => sum + failure.nestedCauses.length,
      0,
    ),
    complete: failures.length > 0
      && failures.every((failure) => failure.nestedCauses.length > 0),
    conflict: false,
    provenanceIds: context.provenanceIdsForEvidence(evidenceIds).slice(0, 16),
  };
}

export const causalChainParameter = Object.freeze({
  id: "causal_chain",
  label: "Causal evidence",
  definition: "Evidence connects the final symptom to the underlying behavior or condition that caused it.",
  profiles: {
    "ci-failure": { weight: 30, applicability: "required" },
    "bug-fix": { weight: 20, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    const fact = assessment.facts.causalChain;
    const status = fact.conflict ? "conflicting"
      : fact.supportedLinkCount === 0 ? "absent"
        : fact.complete ? "satisfied" : "partial";
    return evaluateVerifiedParameter(assessment, {
      id: "causal_chain",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["visible-evidence", "verified-retrieval"]],
      finding: status === "satisfied"
        ? `Verified evidence supports a complete causal chain with ${fact.supportedLinkCount} link(s).`
        : status === "partial"
          ? `Verified evidence supports ${fact.supportedLinkCount} causal link(s), but the chain is incomplete.`
          : status === "conflicting"
            ? "Verified evidence supports incompatible causal explanations."
            : "No verified evidence connects the final symptom to an underlying cause.",
      nextAction: status === "satisfied" ? null
        : "Supply the diagnostic evidence connecting the final symptom to the underlying behavior or condition.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
