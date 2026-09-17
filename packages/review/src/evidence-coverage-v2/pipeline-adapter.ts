import {
  EVIDENCE_COVERAGE_V2_LIMITS,
  hashText,
  type EvidenceCoverageV2BindingContext,
  type EvidenceCoverageV2Identity,
  type EvidenceCoverageV2Integrity,
  type EvidenceCoverageV2Provenance,
  type IntakeOutput,
  type OptimizationResult,
  type PipelineClassificationEnvelope,
  type VerificationResult,
} from "@context-overflow/core";
import { createEvidenceAccess, type EvidenceAccess } from "./evidence-access.js";
import { createCombinedFailureSet, type CombinedFailureSet } from "./failure-set.js";
import type {
  DependencyResolution,
  EvidenceCoverageV2Ports,
  PrimarySourceResolution,
  RunIdentity,
} from "./ports.js";
import {
  BUILT_IN_RUN_IDENTITY_PROVIDERS,
  resolveRunIdentity,
} from "./run-identity/index.js";

export interface PipelineEvidenceCoverageV2Input {
  readonly intake: IntakeOutput;
  readonly envelope: PipelineClassificationEnvelope;
  readonly optimization: OptimizationResult;
  readonly verification: VerificationResult;
  readonly identity?: EvidenceCoverageV2Identity;
  readonly ports?: EvidenceCoverageV2Ports;
  readonly signal?: AbortSignal;
}

export interface PipelineEvidenceCoverageAdapterContext {
  readonly input: PipelineEvidenceCoverageV2Input;
  readonly signal: AbortSignal;
  readonly integrity: EvidenceCoverageV2Integrity;
  readonly evidenceAccess: EvidenceAccess;
  readonly failureSet: CombinedFailureSet;
  readonly runIdentity: RunIdentity | null;
  readonly revisionStatus: "compatible" | "incompatible" | "unknown" | "unverifiable";
  readonly sourceResolutions: ReadonlyMap<string, PrimarySourceResolution>;
  readonly sourceProvenanceIdByFailureId: ReadonlyMap<string, string>;
  readonly dependencyResolution: DependencyResolution | null;
  readonly provenance: readonly EvidenceCoverageV2Provenance[];
  readonly provenanceIdByEvidenceId: ReadonlyMap<string, string>;
  readonly bindingContext: EvidenceCoverageV2BindingContext;
  provenanceIdsForEvidence(evidenceIds: readonly string[]): string[];
}

function revisionFacts(
  input: PipelineEvidenceCoverageV2Input,
  runIdentity: RunIdentity | null,
) {
  const comparisons = input.optimization.originalAnalysis.authorizedSourceComparisons ?? [];
  const mismatch = comparisons.some(({ status }) => status === "mismatch");
  const compatible = comparisons.length > 0
    && comparisons.every(({ status }) => status === "equal");
  return {
    status: mismatch ? "incompatible" as const
      : compatible ? "compatible" as const : "unknown" as const,
    failingRevision: comparisons[0]?.capturedFacts.revision ?? runIdentity?.sha ?? null,
    sourceRevision: comparisons[0]?.currentFacts.revision ?? null,
  };
}

export async function adaptPipelineEvidenceCoverageInput(
  input: PipelineEvidenceCoverageV2Input & { readonly identity: EvidenceCoverageV2Identity },
): Promise<PipelineEvidenceCoverageAdapterContext> {
  const signal = input.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const evidenceAccess = await createEvidenceAccess({
    optimization: input.optimization,
    caseHandle: input.identity.caseHandle,
    ...(input.ports?.retrievalCapability === undefined
      ? {}
      : { retrievalCapability: input.ports.retrievalCapability }),
    signal,
  });
  const failureSet = createCombinedFailureSet(input.optimization, evidenceAccess);
  const runIdentity = await resolveRunIdentity({
    request: input.intake.request,
    sources: input.intake.sources.map(({ artifact }) => ({
      sourceId: artifact.id,
      name: artifact.name,
      content: artifact.content,
    })),
  }, input.ports?.runIdentityProviders ?? BUILT_IN_RUN_IDENTITY_PROVIDERS, signal);
  const revision = revisionFacts(input, runIdentity);

  const sourceResolutions = new Map<string, PrimarySourceResolution>();
  if (input.envelope.routing.kind === "bug-fix"
    && input.ports?.primarySourceResolver !== undefined) {
    for (const material of failureSet.failures) {
      signal.throwIfAborted();
      const resolution = await input.ports.primarySourceResolver.resolve({
        failureId: material.failure.failureId,
        sourceId: material.failure.sourceId,
        messages: material.failure.messages,
        frames: material.failure.frames,
        diagnosticEvidenceIds: material.accessibleEvidenceIds,
        runIdentity,
      }, signal);
      if (resolution !== null) {
        sourceResolutions.set(material.failure.failureId, resolution);
      }
    }
  }
  const dependencyResolution = input.envelope.routing.kind === "bug-fix"
    && input.ports?.dependencyResolver !== undefined && sourceResolutions.size > 0
    ? await input.ports.dependencyResolver.resolve({
      workflow: "bug-fix",
      primarySources: [...sourceResolutions.values()],
    }, signal)
    : null;

  const request: Extract<EvidenceCoverageV2Provenance, { kind: "request-classification" }> = {
    id: "request-classification",
    kind: "request-classification",
    requestDigest: hashText(JSON.stringify({
      request: input.intake.request,
      classification: input.intake.intent,
    })),
    classification: input.intake.intent,
    requestedOutcome: input.envelope.routing.kind === "bug-fix"
      ? "bug-fix" : "ci-diagnosis",
  };
  const runRevision: Extract<EvidenceCoverageV2Provenance, { kind: "run-revision" }> | null =
    runIdentity === null && revision.failingRevision === null
      && revision.sourceRevision === null ? null : {
        id: "run-revision",
        kind: "run-revision",
        provider: runIdentity?.provider ?? "authorized-source-comparison",
        repository: runIdentity?.repository ?? null,
        ref: runIdentity?.ref ?? null,
        sha: runIdentity?.sha ?? null,
        workflow: runIdentity?.workflow ?? null,
        runId: runIdentity?.runId ?? null,
        attempt: runIdentity?.attempt ?? null,
        job: runIdentity?.job ?? null,
        capturedAt: runIdentity?.capturedAt ?? null,
        failingRevision: revision.failingRevision,
        sourceRevision: revision.sourceRevision,
        compatibility: revision.status,
      };
  const sourceResolutionEntries = [...sourceResolutions.entries()].slice(0, 32);
  const sourceProvenanceIdByFailureId = new Map(
    sourceResolutionEntries.map(([failureId], index) => [failureId, `source-resolution-${index}`]),
  );
  const sourceProvenance: EvidenceCoverageV2Provenance[] =
    sourceResolutionEntries
      .map(([, resolution], index) => ({
        id: `source-resolution-${index}`,
        kind: "authorized-source-resolution",
        resolver: input.ports!.primarySourceResolver!.id,
        authorizationScopeDigest: resolution.authorizationScopeDigest,
        sourcePath: resolution.sourcePath,
        symbol: resolution.symbol,
        range: resolution.range,
        sourceHash: resolution.sourceHash,
        diagnosticEvidenceIds: [...new Set(resolution.diagnosticEvidenceIds)]
          .slice(0, EVIDENCE_COVERAGE_V2_LIMITS.maxCitationsPerParameter),
        candidateCount: resolution.candidates,
        readable: resolution.readable,
        inspectable: resolution.inspectable,
        resolutionComplete: resolution.resolutionComplete,
        revisionStatus: resolution.revisionStatus,
      }));
  const dependencyProvenance: EvidenceCoverageV2Provenance[] =
    dependencyResolution === null ? [] : [{
      id: "dependency-resolution",
      kind: "authorized-dependency-resolution",
      resolver: input.ports!.dependencyResolver!.id,
      authorizationScopeDigest: dependencyResolution.authorizationScopeDigest,
      availability: dependencyResolution.availability,
      relevantDependencies: [...dependencyResolution.relevantDependencies],
      resolvedDependencies: [...dependencyResolution.resolvedDependencies],
      missingNoncriticalDependencies: [...dependencyResolution.missingNoncriticalDependencies],
      missingCriticalDependencies: [...dependencyResolution.missingCriticalDependencies],
    }];
  const preferredEvidenceIds = failureSet.failures
    .flatMap(({ accessibleEvidenceIds }) => accessibleEvidenceIds);
  const reserved = 1 + (runRevision === null ? 0 : 1)
    + sourceProvenance.length + dependencyProvenance.length;
  const evidenceProvenance = evidenceAccess.provenanceFor(
    preferredEvidenceIds,
    Math.max(0, EVIDENCE_COVERAGE_V2_LIMITS.maxProvenance - reserved),
  );
  const provenance = [
    request,
    ...evidenceProvenance.provenance,
    ...(runRevision === null ? [] : [runRevision]),
    ...sourceProvenance,
    ...dependencyProvenance,
  ];
  const provenanceIdByEvidenceId = evidenceProvenance.provenanceIdByEvidenceId;
  return {
    input,
    signal,
    integrity: input.verification.implementation === "evidence-integrity-v1"
      && input.verification.decision === "passed"
      ? { status: "validated" }
      : {
        status: "failed",
        reason: input.verification.implementation === "evidence-integrity-v1"
          ? input.verification.failures[0] ?? "Protected evidence integrity verification failed."
          : "Validated preparation integrity is unavailable.",
      },
    evidenceAccess,
    failureSet,
    runIdentity,
    revisionStatus: revision.status,
    sourceResolutions,
    sourceProvenanceIdByFailureId,
    dependencyResolution,
    provenance,
    provenanceIdByEvidenceId,
    bindingContext: {
      identity: input.identity,
      evidenceSet: evidenceAccess.binding,
      request,
      evidenceOccurrences: evidenceAccess.records.map(({ occurrence }) => occurrence),
    },
    provenanceIdsForEvidence(evidenceIds) {
      return [...new Set(evidenceIds.flatMap((id) => {
        const provenanceId = provenanceIdByEvidenceId.get(id);
        return provenanceId === undefined ? [] : [provenanceId];
      }))].slice(0, EVIDENCE_COVERAGE_V2_LIMITS.maxProvenancePerFact);
    },
  };
}
