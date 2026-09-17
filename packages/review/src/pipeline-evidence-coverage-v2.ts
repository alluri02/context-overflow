import {
  deriveCausalChainFact,
  deriveDependencyContextFact,
  deriveEventSequenceFact,
  deriveEvidenceCompletenessFact,
  deriveEvidenceConsistencyFact,
  deriveFailureLocusFact,
  deriveObservedFailureFact,
  derivePrimaryFailurePointFact,
  deriveRunRelevanceFact,
  deriveTaskIntentFact,
  evaluateEvidenceCoverageV2,
  hashText,
  unavailableEvidenceCoverageV2,
} from "@context-overflow/core";
import type {
  EvidenceCoverageV2BindingContext,
  EvidenceCoverageV2Projection,
  EvidenceCoverageV2Provenance,
  EvidenceCoverageV2VerifiedFacts,
  EvidenceCoverageV2PipelineParameterContext,
  IntakeOutput,
  OptimizationResult,
  PipelineClassificationEnvelope,
  ProtectionResult,
  VerificationInput,
  VerificationResult,
} from "@context-overflow/core";

function evaluation(
  optimization: OptimizationResult,
  detectorId: "CQ-03" | "CQ-06" | "CQ-07" | "legacy-conflict",
) {
  return [...optimization.gapEvaluations, ...optimization.conflictEvaluations]
    .find((candidate) => candidate.detectorId === detectorId);
}

function evidenceProvenance(
  optimization: OptimizationResult,
): EvidenceCoverageV2Provenance[] {
  return optimization.noise.preparedContext.context.evidenceManifest.slice(0, 120).map((span, index) => {
    const coverage = optimization.noise.preparedContext.evidenceCoverage[index];
    if (coverage === undefined || coverage.evidenceId !== span.id) {
      throw new TypeError("The optimized evidence manifest is missing its exact coverage entry.");
    }
    const occurrence = {
      evidenceId: span.id,
      sourceId: span.artifactId,
      range: span.range,
      category: span.category,
      hash: span.hash,
    };
    return coverage.outputRange === null ? {
      id: `evidence-${index}`,
      kind: "verified-retrieval" as const,
      occurrence,
      retrievalHandle: coverage.storage.handle,
    } : {
      id: `evidence-${index}`,
      kind: "visible-evidence" as const,
      occurrence,
    };
  });
}

function evidenceIds(
  optimization: OptimizationResult,
  categories?: readonly string[],
): string[] {
  return optimization.noise.preparedContext.context.evidenceManifest
    .filter((span) => categories === undefined || categories.includes(span.category))
    .map(({ id }) => id);
}

function provenanceIdsForEvidence(
  provenance: readonly EvidenceCoverageV2Provenance[],
  ids: readonly string[],
): string[] {
  const wanted = new Set(ids);
  return provenance.flatMap((item) =>
    (item.kind === "visible-evidence" || item.kind === "verified-retrieval")
      && wanted.has(item.occurrence.evidenceId) ? [item.id] : []);
}

function runRevisionProvenance(
  optimization: OptimizationResult,
): Extract<EvidenceCoverageV2Provenance, { kind: "run-revision" }> | undefined {
  const comparisons = optimization.originalAnalysis.authorizedSourceComparisons ?? [];
  if (comparisons.length === 0) {
    const failure = optimization.originalAnalysis.failures[0];
    if (failure === undefined) return undefined;
    return {
      id: "run-revision",
      kind: "run-revision",
      runId: failure.failureId,
      failingRevision: null,
      sourceRevision: null,
      compatibility: "unverifiable",
    };
  }
  const mismatch = comparisons.some(({ status }) => status === "mismatch");
  const compatible = comparisons.every(({ status }) => status === "equal");
  const comparison = comparisons[0]!;
  return {
    id: "run-revision",
    kind: "run-revision",
    runId: optimization.originalAnalysis.projection?.contradictions.declarations
      .find(({ runId }) => runId !== null)?.runId ?? "authorized-source-comparison",
    failingRevision: comparison.capturedFacts.revision,
    sourceRevision: comparison.currentFacts.revision,
    compatibility: mismatch ? "incompatible" : compatible ? "compatible" : "unverifiable",
  };
}

function sourceResolutionProvenance(
  optimization: OptimizationResult,
  diagnosticEvidenceIds: readonly string[],
): Extract<EvidenceCoverageV2Provenance, { kind: "authorized-source-resolution" }> | undefined {
  const matches = optimization.originalAnalysis.projection?.sourceMatches;
  const comparisons = optimization.originalAnalysis.authorizedSourceComparisons ?? [];
  if (diagnosticEvidenceIds.length === 0
    || matches === undefined || matches.unavailable || matches.status !== "unique") return undefined;
  const sourceIds = new Set(matches.matches.flatMap(({ sourceIds }) => sourceIds));
  if (sourceIds.size !== 1) return undefined;
  const sourceId = [...sourceIds][0]!;
  const exact = matches.exactContentMatches.find((candidate) => candidate.sourceId === sourceId);
  const comparison = comparisons.find(({ current }) => current.sourceId === sourceId);
  const revisionStatus = comparison?.status === "equal" ? "compatible"
    : comparison?.status === "mismatch" ? "incompatible"
      : comparison === undefined ? "unknown" : "unverifiable";
  return {
    id: "source-resolution",
    kind: "authorized-source-resolution",
    resolver: "pipeline-source-match-v1",
    authorizationScopeDigest: hashText(JSON.stringify(optimization.originalAnalysis.sources)),
    sourcePath: sourceId,
    symbol: null,
    range: null,
    sourceHash: exact?.sourceHash ?? comparison?.current.hash
      ?? optimization.originalAnalysis.sources.find((source) => source.sourceId === sourceId)?.hash
      ?? hashText(sourceId),
    diagnosticEvidenceIds: [...diagnosticEvidenceIds].slice(0, 16),
    candidateCount: sourceIds.size,
    readable: exact !== undefined,
    inspectable: exact !== undefined,
    resolutionComplete: exact !== undefined && revisionStatus === "compatible",
    revisionStatus,
  };
}

export interface PipelineEvidenceCoverageV2Input {
  readonly intake: IntakeOutput;
  readonly envelope: PipelineClassificationEnvelope;
  readonly optimization: OptimizationResult;
  readonly protection: ProtectionResult;
  readonly verification: VerificationResult;
  readonly currentReview: VerificationInput["currentReview"];
  readonly identity?: EvidenceCoverageV2BindingContext["identity"];
}

export function calculatePipelineEvidenceCoverageV2(
  input: PipelineEvidenceCoverageV2Input,
): EvidenceCoverageV2Projection {
  if (input.verification.implementation !== "evidence-integrity-v1") {
    return unavailableEvidenceCoverageV2("optimizer-assessment-missing");
  }
  if (input.identity === undefined) {
    return unavailableEvidenceCoverageV2("optimizer-assessment-missing");
  }
  const document = input.optimization.noise.preparedContext;
  const identity = input.identity;
  const request = {
    id: "request-classification",
    kind: "request-classification" as const,
    requestDigest: hashText(JSON.stringify({
      request: input.intake.request,
      classification: input.intake.intent,
    })),
    classification: input.intake.intent,
    requestedOutcome: input.envelope.routing.kind === "bug-fix"
      ? "bug-fix" as const : "ci-diagnosis" as const,
  };
  const occurrenceProvenance = evidenceProvenance(input.optimization);
  const availableEvidenceIds = new Set(occurrenceProvenance.flatMap((item) =>
    item.kind === "visible-evidence" || item.kind === "verified-retrieval"
      ? [item.occurrence.evidenceId] : []));
  const observedIds = evidenceIds(input.optimization, [
    "error-message", "exception-type", "failing-test",
  ]).filter((id) => availableEvidenceIds.has(id));
  const locusIds = evidenceIds(input.optimization, [
    "stack-frame", "path", "line-number", "failing-test",
  ]).filter((id) => availableEvidenceIds.has(id));
  const runRevision = runRevisionProvenance(input.optimization);
  const sourceResolution = input.envelope.routing.kind === "bug-fix"
    ? sourceResolutionProvenance(input.optimization, [...new Set([...observedIds, ...locusIds])])
    : undefined;
  const provenance: EvidenceCoverageV2Provenance[] = [
    request,
    ...occurrenceProvenance,
    ...(runRevision === undefined ? [] : [runRevision]),
    ...(sourceResolution === undefined ? [] : [sourceResolution]),
  ];
  const parameterContext: EvidenceCoverageV2PipelineParameterContext = {
    intake: input.intake,
    envelope: input.envelope,
    optimization: input.optimization,
    provenance,
    runRevision,
    sourceResolution,
    evidenceIds: (categories) => evidenceIds(input.optimization, categories)
      .filter((id) => availableEvidenceIds.has(id)),
    evidenceDescriptions: (categories) => input.optimization.noise.preparedContext
      .context.evidenceManifest
      .filter((span) => categories.includes(span.category))
      .map(({ content }) => content),
    provenanceIdsForEvidence: (ids) =>
      provenanceIdsForEvidence(provenance, ids),
    evaluation: (detectorId) => evaluation(input.optimization, detectorId),
  };
  const shared = {
    taskIntent: deriveTaskIntentFact(parameterContext),
    observedFailure: deriveObservedFailureFact(parameterContext),
    failureLocus: deriveFailureLocusFact(parameterContext),
    causalChain: deriveCausalChainFact(parameterContext),
    evidenceCompleteness: deriveEvidenceCompletenessFact(parameterContext),
    evidenceConsistency: deriveEvidenceConsistencyFact(parameterContext),
    runRelevance: deriveRunRelevanceFact(parameterContext),
    eventSequence: deriveEventSequenceFact(parameterContext),
  };
  const facts: EvidenceCoverageV2VerifiedFacts =
    input.envelope.routing.kind === "ci-failure" ? {
      workflow: "ci-failure",
      ...shared,
    } : {
      workflow: "bug-fix",
      ...shared,
      primaryFailurePoint: derivePrimaryFailurePointFact(parameterContext),
      dependencyContext: deriveDependencyContextFact(parameterContext),
    };
  const context: EvidenceCoverageV2BindingContext = {
    identity,
    request,
    evidenceOccurrences: document.context.evidenceManifest.map((span, index) => {
      const coverage = document.evidenceCoverage[index]!;
      return {
        evidenceId: span.id,
        sourceId: span.artifactId,
        range: span.range,
        category: span.category,
        hash: span.hash,
        visible: coverage.outputRange !== null,
        retrievalHandle: coverage.storage.handle,
      };
    }),
  };
  return evaluateEvidenceCoverageV2({
    value: {
      method: "evidence-coverage-facts-v2",
      schemaVersion: 2,
      workflow: facts.workflow,
      identity,
      integrity: input.verification.decision === "passed"
        ? { status: "validated" }
        : {
          status: "failed",
          reason: input.verification.failures[0]
            ?? "Protected evidence integrity verification failed.",
        },
      provenance,
      facts,
    },
    assessedIdentity: identity,
  }, context);
}
