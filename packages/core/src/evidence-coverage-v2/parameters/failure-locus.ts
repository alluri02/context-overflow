import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";
import type { EvidenceCoverageV2PipelineParameterContext } from "./pipeline.js";

const FAILURE_LOCUS_CATEGORIES = [
  "stack-frame",
  "path",
  "line-number",
  "failing-test",
] as const;

export function deriveFailureLocusFact(context: EvidenceCoverageV2PipelineParameterContext) {
  const evidenceIds = context.evidenceIds(FAILURE_LOCUS_CATEGORIES);
  const failures = context.optimization.originalAnalysis.projection?.diagnostics.sources
    .flatMap(({ failures: values }) => values) ?? [];
  const locations = [
    ...failures.flatMap(({ frames }) => frames),
    ...context.evidenceDescriptions(FAILURE_LOCUS_CATEGORIES),
  ];
  return {
    locations: [...new Set(locations)].slice(0, 32),
    unique: failures.length === 1 && evidenceIds.length > 0,
    conflict: false,
    provenanceIds: context.provenanceIdsForEvidence(evidenceIds).slice(0, 16),
  };
}

export const failureLocusParameter = Object.freeze({
  id: "failure_locus",
  label: "Failure locus",
  definition: "The failed workflow, job, step, command, test, component, stack frame, function, or code area is identifiable.",
  profiles: {
    "ci-failure": { weight: 15, applicability: "required" },
    "bug-fix": { weight: 10, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    const fact = assessment.facts.failureLocus;
    const status = fact.conflict ? "conflicting"
      : fact.locations.length === 0 ? "absent"
        : fact.unique ? "satisfied" : "partial";
    return evaluateVerifiedParameter(assessment, {
      id: "failure_locus",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["visible-evidence", "verified-retrieval"]],
      finding: status === "satisfied"
        ? `The failure locus is uniquely identified as ${fact.locations[0]}.`
        : status === "partial"
          ? "Failure-locus evidence exists, but it does not identify one bounded location."
          : status === "conflicting"
            ? "Verified evidence identifies conflicting failure locations."
            : "The failed workflow, job, step, command, test, component, or code area is not identified.",
      nextAction: status === "satisfied" ? null
        : "Supply the workflow, job, step, command, test, component, stack frame, or code area where the failure surfaced.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
