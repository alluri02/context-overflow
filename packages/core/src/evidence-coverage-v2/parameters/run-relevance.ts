import { evaluateVerifiedParameter, provenanceOfKind } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";
import type { EvidenceCoverageV2PipelineParameterContext } from "./pipeline.js";

export function deriveRunRelevanceFact(context: EvidenceCoverageV2PipelineParameterContext) {
  const runIds = context.optimization.originalAnalysis.projection?.contradictions.declarations
    .flatMap(({ runId }) => runId === null ? [] : [runId]) ?? [];
  return {
    targetRunIdentified: runIds.length > 0 || context.runRevision !== undefined,
    occurrenceMatchesTargetRun: context.runRevision !== undefined
      && context.runRevision.compatibility !== "incompatible",
    conflict: context.runRevision?.compatibility === "incompatible",
    provenanceIds: context.runRevision === undefined ? [] : [context.runRevision.id],
  };
}

export const runRelevanceParameter = Object.freeze({
  id: "run_relevance",
  label: "Freshness and run relevance",
  definition: "Evidence belongs to the failure occurrence and revision being investigated rather than merely being the newest available material.",
  profiles: {
    "ci-failure": { weight: 5, applicability: "required" },
    "bug-fix": { weight: 5, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    const fact = assessment.facts.runRelevance;
    const revisions = provenanceOfKind(assessment, fact.provenanceIds, "run-revision");
    const revisionIdentified = revisions.some(({ failingRevision }) => failingRevision !== null);
    const incompatible = revisions.some(({ compatibility }) => compatibility === "incompatible");
    const status = fact.conflict || incompatible ? "conflicting"
      : !fact.targetRunIdentified || !fact.occurrenceMatchesTargetRun ? "absent"
        : revisionIdentified ? "satisfied" : "partial";
    return evaluateVerifiedParameter(assessment, {
      id: "run_relevance",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["run-revision"]],
      finding: status === "satisfied"
        ? "Verified run and revision identity ties the evidence to the target failure occurrence."
        : status === "partial"
          ? "The target run is identified, but its relevant revision is not fully identified."
          : status === "conflicting"
            ? "Verified run or revision identity conflicts with the target investigation."
            : "The evidence cannot be tied to the target failure occurrence.",
      nextAction: status === "satisfied" ? null
        : "Supply the target run/job identity and relevant failing revision.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
