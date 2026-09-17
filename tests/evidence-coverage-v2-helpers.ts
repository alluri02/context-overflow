import {
  NormalizedEvidenceCoverageV2AssessmentSchema,
} from "@context-overflow/core/evidence-coverage-v2";
import type {
  EvidenceCoverageV2BindingContext,
  EvidenceCoverageV2Workflow,
  NormalizedEvidenceCoverageV2Assessment,
} from "@context-overflow/core/evidence-coverage-v2";
import type { ValidatedReview } from "@context-overflow/review";
import { evidenceCoverageV2ContextFor } from "@context-overflow/review";

export function coverageAssessmentForReview(
  review: ValidatedReview,
  workflow?: EvidenceCoverageV2Workflow,
): NormalizedEvidenceCoverageV2Assessment {
  return coverageAssessmentForContext(evidenceCoverageV2ContextFor(review), workflow);
}

export function coverageAssessmentForContext(
  context: EvidenceCoverageV2BindingContext,
  workflow: EvidenceCoverageV2Workflow =
  context.request.requestedOutcome === "bug-fix" ? "bug-fix" : "ci-failure",
): NormalizedEvidenceCoverageV2Assessment {
  const occurrence = context.evidenceOccurrences[0];
  if (occurrence === undefined) {
    throw new Error("Synthetic v2 assessment requires one prepared evidence occurrence.");
  }
  const evidenceProvenance = occurrence.visible ? {
    id: "failure-evidence",
    kind: "visible-evidence" as const,
    occurrence: {
      evidenceId: occurrence.evidenceId,
      sourceId: occurrence.sourceId,
      range: occurrence.range,
      category: occurrence.category,
      hash: occurrence.hash,
    },
  } : {
    id: "failure-evidence",
    kind: "verified-retrieval" as const,
    occurrence: {
      evidenceId: occurrence.evidenceId,
      sourceId: occurrence.sourceId,
      range: occurrence.range,
      category: occurrence.category,
      hash: occurrence.hash,
    },
    retrievalHandle: occurrence.retrievalHandle,
  };
  const provenance = [
    { ...context.request },
    evidenceProvenance,
    {
      id: "run-revision",
      kind: "run-revision" as const,
      runId: "synthetic-run",
      failingRevision: "revision-1",
      sourceRevision: "revision-1",
      compatibility: "compatible" as const,
    },
    ...(workflow === "bug-fix" ? [
      {
        id: "source-resolution",
        kind: "authorized-source-resolution" as const,
        resolver: "synthetic-resolver",
        authorizationScopeDigest: context.identity.packageDigest,
        sourcePath: "src/synthetic.ts",
        symbol: "syntheticFailure",
        range: null,
        sourceHash: occurrence.hash,
        diagnosticEvidenceIds: [occurrence.evidenceId],
        candidateCount: 1,
        readable: true,
        inspectable: true,
        resolutionComplete: true,
        revisionStatus: "compatible" as const,
      },
      {
        id: "dependency-resolution",
        kind: "authorized-dependency-resolution" as const,
        resolver: "synthetic-resolver",
        authorizationScopeDigest: context.identity.packageDigest,
        availability: "available" as const,
        relevantDependencies: ["synthetic dependency"],
        resolvedDependencies: ["synthetic dependency"],
        missingNoncriticalDependencies: [],
        missingCriticalDependencies: [],
      },
    ] : []),
  ];
  const shared = {
    taskIntent: {
      targetFailureIdentified: true,
      desiredOutcomeIdentified: true,
      scopeIdentified: true,
      rootCauseRequested: false,
      conflict: false,
      provenanceIds: ["request-classification"],
    },
    observedFailure: {
      completeSignal: true,
      conflict: false,
      provenanceIds: ["failure-evidence"],
    },
    failureLocus: {
      locations: ["synthetic failure"],
      unique: true,
      conflict: false,
      provenanceIds: ["failure-evidence"],
    },
    causalChain: {
      supportedLinkCount: 2,
      complete: true,
      conflict: false,
      provenanceIds: ["failure-evidence"],
    },
    evidenceCompleteness: {
      criticalOmissions: [],
      noncriticalOmissions: [],
      conflict: false,
      provenanceIds: ["failure-evidence", "run-revision"],
    },
    evidenceConsistency: {
      conflicts: [],
      provenanceIds: ["failure-evidence", "run-revision"],
    },
    runRelevance: {
      targetRunIdentified: true,
      occurrenceMatchesTargetRun: true,
      conflict: false,
      provenanceIds: ["run-revision"],
    },
    eventSequence: {
      orderedEventCount: 3,
      complete: true,
      criticalGap: false,
      conflict: false,
      provenanceIds: ["failure-evidence", "run-revision"],
    },
  };
  return NormalizedEvidenceCoverageV2AssessmentSchema.parse({
    method: "evidence-coverage-facts-v2",
    schemaVersion: 2,
    workflow,
    identity: context.identity,
    integrity: { status: "validated" },
    provenance,
    facts: workflow === "ci-failure" ? {
      workflow,
      ...shared,
    } : {
      workflow,
      ...shared,
      primaryFailurePoint: {
        derivedEvidenceIds: [occurrence.evidenceId],
        conflict: false,
        provenanceIds: ["failure-evidence", "source-resolution"],
      },
      dependencyContext: {
        conflict: false,
        provenanceIds: ["dependency-resolution"],
      },
    },
  });
}
