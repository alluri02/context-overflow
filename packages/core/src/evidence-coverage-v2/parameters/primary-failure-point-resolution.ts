import {
  evaluateVerifiedParameter,
  provenanceOfKind,
} from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";
import type { EvidenceCoverageV2PipelineParameterContext } from "./pipeline.js";

export function derivePrimaryFailurePointFact(
  context: EvidenceCoverageV2PipelineParameterContext,
) {
  const derivedEvidenceIds = context.sourceResolution?.diagnosticEvidenceIds ?? [];
  return {
    derivedEvidenceIds,
    conflict: context.sourceResolution?.revisionStatus === "incompatible",
    provenanceIds: [
      ...context.provenanceIdsForEvidence(derivedEvidenceIds),
      ...(context.sourceResolution === undefined ? [] : [context.sourceResolution.id]),
    ].slice(0, 16),
  };
}

export const primaryFailurePointResolutionParameter = Object.freeze({
  id: "primary_failure_point_resolution",
  label: "Primary failure-point resolution",
  definition: "A primary failure point can be derived from supplied diagnostics and resolves uniquely to readable source or configuration at the relevant revision.",
  profiles: {
    "bug-fix": { weight: 18, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    if (assessment.facts.workflow !== "bug-fix") {
      throw new Error("Primary failure-point resolution requires bug-fix verified facts.");
    }
    const fact = assessment.facts.primaryFailurePoint;
    const occurrences = fact.provenanceIds.flatMap((id) => {
      const visible = provenanceOfKind(assessment, [id], "visible-evidence");
      const retrieved = provenanceOfKind(assessment, [id], "verified-retrieval");
      return [...visible, ...retrieved];
    });
    const source = provenanceOfKind(assessment, fact.provenanceIds, "authorized-source-resolution");
    const citedEvidence = new Set(occurrences.map(({ occurrence }) => occurrence.evidenceId));
    if (fact.derivedEvidenceIds.some((id) => !citedEvidence.has(id))
      || source.some(({ diagnosticEvidenceIds }) =>
        fact.derivedEvidenceIds.some((id) => !diagnosticEvidenceIds.includes(id)))) {
      throw new Error("Primary failure-point facts contradict their cited diagnostic provenance.");
    }
    const resolution = source.length === 1 ? source[0] : undefined;
    const status = fact.conflict
      || resolution?.revisionStatus === "incompatible" ? "conflicting"
      : fact.derivedEvidenceIds.length === 0 || resolution === undefined
        || resolution.candidateCount !== 1 || !resolution.readable || !resolution.inspectable
        || resolution.revisionStatus === "unknown" || resolution.revisionStatus === "unverifiable"
        ? "absent"
        : resolution.resolutionComplete ? "satisfied" : "partial";
    return evaluateVerifiedParameter(assessment, {
      id: "primary_failure_point_resolution",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [
        ["visible-evidence", "verified-retrieval"],
        ["authorized-source-resolution"],
      ],
      finding: status === "satisfied"
        ? `The diagnostic evidence resolves uniquely to readable source at ${resolution?.sourcePath}.`
        : status === "partial"
          ? "The primary failure point resolves uniquely, but part of the bounded source resolution is incomplete."
          : status === "conflicting"
            ? "The derived failure point or its source revision conflicts with verified facts."
            : resolution?.revisionStatus === "unknown" || resolution?.revisionStatus === "unverifiable"
              ? "The bug-fix source revision is unknown or unverifiable."
              : "The primary failure point is absent, ambiguous, unresolved, unreadable, or uninspectable.",
      nextAction: status === "satisfied" ? null
        : "Resolve the diagnostic change point uniquely within authorized scope and verify readable source at the failing revision.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
