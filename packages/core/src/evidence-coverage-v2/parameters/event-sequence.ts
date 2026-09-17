import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";
import type { EvidenceCoverageV2PipelineParameterContext } from "./pipeline.js";

export function deriveEventSequenceFact(context: EvidenceCoverageV2PipelineParameterContext) {
  const failures = context.optimization.originalAnalysis.projection?.diagnostics.sources
    .flatMap(({ failures: values }) => values) ?? [];
  const diagnosticSources = context.optimization.originalAnalysis.projection?.diagnostics.sources ?? [];
  const allEvidenceIds = context.evidenceIds();
  const cq03 = context.evaluation("CQ-03");
  const cq07 = context.evaluation("CQ-07");
  const legacyConflict = context.evaluation("legacy-conflict");
  return {
    orderedEventCount: failures.length,
    complete: failures.length > 0
      && diagnosticSources.every(({ complete }) => complete)
      && cq03?.outcome === "not-detected",
    criticalGap: failures.length === 0 || cq03?.outcome === "detected",
    conflict: cq07?.outcome === "detected"
      || legacyConflict?.outcome === "detected",
    provenanceIds: [
      ...context.provenanceIdsForEvidence(allEvidenceIds),
      ...(context.runRevision === undefined ? [] : [context.runRevision.id]),
    ].slice(0, 16),
  };
}

export const eventSequenceParameter = Object.freeze({
  id: "event_sequence",
  label: "Chronological integrity",
  definition: "The sequence leading to the failure can be reconstructed using source order, run/job identifiers, timestamps, trace information, and causal markers.",
  profiles: {
    "ci-failure": { weight: 10, applicability: "required" },
    "bug-fix": { weight: 7, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    const fact = assessment.facts.eventSequence;
    const status = fact.conflict ? "conflicting"
      : fact.criticalGap || fact.orderedEventCount === 0 ? "absent"
        : fact.complete ? "satisfied" : "partial";
    return evaluateVerifiedParameter(assessment, {
      id: "event_sequence",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["visible-evidence", "verified-retrieval", "run-revision"]],
      finding: status === "satisfied"
        ? `The failure sequence is reconstructed from ${fact.orderedEventCount} ordered event(s).`
        : status === "partial"
          ? `${fact.orderedEventCount} ordered event(s) are available, but the sequence is incomplete.`
          : status === "conflicting"
            ? "Verified ordering or causal markers conflict."
            : "The failure sequence cannot be reconstructed sufficiently.",
      nextAction: status === "satisfied" ? null
        : "Supply source ordering, run/job identifiers, step boundaries, trace IDs, timestamps, or causal markers.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
