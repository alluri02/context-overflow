import {
  CqEvaluationSchema,
  EvidenceContractSchema,
  FindingSchema,
  NoiseResultSchema,
  type CqEvaluation,
  type EvidenceContract,
  type Finding,
  type NoiseResult,
  type OriginalAnalysis,
  type PipelineClassificationEnvelope,
} from "@context-overflow/core";

export interface GapInput {
  readonly originalAnalysis: OriginalAnalysis;
  readonly noise: NoiseResult;
  readonly evidenceContract?: EvidenceContract | null;
  readonly classificationEnvelope?: PipelineClassificationEnvelope;
}

export interface GapResult {
  readonly noise: NoiseResult;
  readonly observations: readonly GapSourceObservation[];
  readonly gapEvaluations: readonly [CqEvaluation, CqEvaluation];
  readonly gapFindings: readonly Finding[];
}

export interface GapSourceObservation {
  readonly sourceId: string;
  readonly originalCapture: "complete" | "truncated" | "unknown";
  readonly deliveredView: "available";
  readonly parserCoverage: "supported" | "partial" | "unknown";
  readonly taskSufficiency: "available" | "unavailable";
  readonly evidenceOrigin: "original-capture" | "file-supplied" | "capture-repaired";
}

function sourceCitations(analysis: OriginalAnalysis, sourceId: string) {
  // Findings carry a bounded citation list even when a large edited prompt
  // replays more source-local observations than the original preparation.
  return analysis.citations
    .filter((citation) => citation.artifactId === sourceId)
    .slice(0, 64);
}

function sourceFactReferences(
  source: NonNullable<OriginalAnalysis["projection"]>["completeness"]["sources"][number],
  diagnostics: NonNullable<OriginalAnalysis["projection"]>["diagnostics"]["sources"][number] | undefined,
): string[] {
  return [
    source.sourceId,
    ...(diagnostics?.failures.flatMap((failure) => [failure.failureId, ...failure.evidenceIds]) ?? []),
  ];
}

function sourceEvidenceOrigin(
  analysis: OriginalAnalysis,
  sourceId: string,
  status: "complete" | "truncated" | "unknown",
): GapSourceObservation["evidenceOrigin"] {
  const matches = analysis.projection?.sourceMatches;
  if (matches?.exactContentMatches.some((match) => match.sourceId === sourceId)
    || matches?.matches.some((match) => match.sourceIds.includes(sourceId))) {
    return "file-supplied";
  }
  return status === "complete" ? "original-capture" : "capture-repaired";
}

function evaluateSource(
  analysis: OriginalAnalysis,
  source: NonNullable<OriginalAnalysis["projection"]>["completeness"]["sources"][number],
): { outcome: CqEvaluation["outcome"]; reasonCodes: string[]; finding?: Finding; references: string[] } {
  const diagnostics = analysis.projection?.diagnostics.sources.find((candidate) => candidate.sourceId === source.sourceId);
  const references = sourceFactReferences(source, diagnostics);
  const citations = sourceCitations(analysis, source.sourceId);
  const countGap = source.countUnit === "failures"
    && source.expectedFailureCount !== null
    && source.expectedFailureCount !== source.capturedFailureCount;
  const explicitMarker = source.missingBlocks.some((block) => /truncat|omit|capture block/i.test(block));

  if (source.status === "truncated" || explicitMarker || countGap) {
    const reasonCodes = [
      ...(explicitMarker ? ["explicit-capture-marker"] : []),
      ...(countGap ? ["compatible-reported-count-gap"] : []),
    ];
    const finding = citations.length === 0 ? undefined : FindingSchema.parse({
      findingId: `gap-cq03-${source.sourceId}`,
      detectorId: "CQ-03",
      category: "gap",
      authority: "deterministic",
      requirementId: null,
      factKind: "original-capture",
      failure: null,
      citations,
      evidenceCoverage: "partial",
      suggestedNextEvidence: [
        "Provide the complete original run output or diagnostic segment for this source.",
      ],
    });
    return {
      outcome: "detected",
      reasonCodes: reasonCodes.length === 0 ? ["incomplete-original-capture"] : reasonCodes,
      ...(finding === undefined ? {} : { finding }),
      references,
    };
  }

  if (source.status === "unknown") {
    if (analysis.projection?.sourceMatches.exactContentMatches.some(({ sourceId }) => sourceId === source.sourceId)) {
      return {
        outcome: "not-detected",
        reasonCodes: ["supplied-source-artifact"],
        references,
      };
    }
    const finding = citations.length === 0 ? undefined : FindingSchema.parse({
      findingId: `gap-cq03-${source.sourceId}`,
      detectorId: "CQ-03",
      category: "gap",
      authority: "deterministic",
      requirementId: null,
      factKind: "parser-coverage",
      failure: null,
      citations,
      evidenceCoverage: "unknown",
      suggestedNextEvidence: [
        "Provide a supported diagnostic capture or an explicit statement of capture completeness.",
      ],
    });
    return {
      outcome: "insufficient-evidence",
      reasonCodes: ["capture-completeness-unknown", "parser-coverage-unknown"],
      ...(finding === undefined ? {} : { finding }),
      references,
    };
  }

  return {
    outcome: "not-detected",
    reasonCodes: ["original-capture-complete"],
    references,
  };
}

interface GapObligation {
  readonly requirementId: string;
  readonly applicability: "always" | "when-referenced" | "when-assertion-values-declared" | "optional";
  readonly failureScope: "workflow" | "source" | "failure";
  readonly sourceScope: "any-source" | "named-source" | "source-range";
  readonly description: string;
}

function defaultObligations(analysis: OriginalAnalysis): readonly GapObligation[] {
  const requirements = analysis.routing === "ci-failure"
    ? [
        {
          requirementId: "failure-signal",
          applicability: "always" as const,
          failureScope: "failure" as const,
          sourceScope: "any-source" as const,
          description: "The captured CI failure signal.",
        },
        {
          requirementId: "assertion-values",
          applicability: "when-assertion-values-declared" as const,
          failureScope: "failure" as const,
          sourceScope: "named-source" as const,
          description: "Expected and received values for each declared assertion.",
        },
        {
          requirementId: "implicated-source",
          applicability: "when-referenced" as const,
          failureScope: "failure" as const,
          sourceScope: "named-source" as const,
          description: "The source artifact named by each failure.",
        },
      ]
    : [
        {
          requirementId: "failure-signal",
          applicability: "always" as const,
          failureScope: "failure" as const,
          sourceScope: "any-source" as const,
          description: "The captured product or runtime failure signal.",
        },
        {
          requirementId: "causal-chain",
          applicability: "always" as const,
          failureScope: "failure" as const,
          sourceScope: "named-source" as const,
          description: "The nested cause or causal chain for each failure.",
        },
        {
          requirementId: "implicated-source",
          applicability: "when-referenced" as const,
          failureScope: "failure" as const,
          sourceScope: "named-source" as const,
          description: "The source artifact named by each failure.",
        },
      ];
  return requirements;
}

function obligationKind(obligation: GapObligation): "assertion" | "cause" | "source" | "signal" | "command" | "other" {
  const value = `${obligation.requirementId} ${obligation.description}`.toLowerCase();
  if (/assert|expected|received|actual|want|got/.test(value)) return "assertion";
  if (/cause|causal|inner|nested|root/.test(value)) return "cause";
  if (/source|file|artifact|implicated/.test(value)) return "source";
  if (/command|reproduc|invocation/.test(value)) return "command";
  if (/failure|signal|diagnostic|test/.test(value)) return "signal";
  return "other";
}

function relevantFailures(
  analysis: OriginalAnalysis,
  obligation: GapObligation,
): NonNullable<OriginalAnalysis["projection"]>["diagnostics"]["sources"][number]["failures"] {
  const sources = analysis.projection?.diagnostics.sources ?? [];
  if (obligation.failureScope === "workflow") return sources.flatMap(({ failures }) => failures);
  if (obligation.failureScope === "source") return sources.flatMap(({ failures }) => failures);
  return sources.flatMap(({ failures }) => failures);
}

function failureCitations(
  analysis: OriginalAnalysis,
  failureId: string,
): NonNullable<OriginalAnalysis["projection"]>["diagnostics"]["sources"][number]["failures"][number]["citations"] {
  const sources = analysis.projection?.diagnostics.sources ?? [];
  return sources.flatMap(({ failures }) => failures)
    .find((failure) => failure.failureId === failureId)?.citations ?? [];
}

function sourceHasNamedArtifact(
  analysis: OriginalAnalysis,
  failure: NonNullable<OriginalAnalysis["projection"]>["diagnostics"]["sources"][number]["failures"][number],
): boolean {
  const sourceMatches = analysis.projection?.sourceMatches;
  const evidence = analysis.projection?.evidence ?? [];
  if (sourceMatches === undefined) return false;
  const failureEvidence = new Set(failure.evidenceIds);
  return sourceMatches.matches.some((match) =>
    match.sourceIds.length > 0 && (
      failureEvidence.has(match.evidenceId)
      || (() => {
        const pathEvidence = evidence.find((candidate) => candidate.id === match.evidenceId);
        return pathEvidence?.category === "path"
          && failure.citations.some((citation) =>
            citation.artifactId === pathEvidence.sourceId
            && citation.range.utf16.start < pathEvidence.range.utf16.end
            && pathEvidence.range.utf16.start < citation.range.utf16.end);
      })()
    ));
}

function isApplicable(obligation: GapObligation, failures: ReturnType<typeof relevantFailures>): boolean {
  if (obligation.applicability === "optional") return false;
  if (obligationKind(obligation) === "cause"
    && failures.length > 0
    && failures.every((failure) =>
      failure.assertions.length > 0
      && failure.nestedCauses.length === 0
      && !failure.messages.some((message) => /caused by|inner|nested|root cause/i.test(message)))) {
    return false;
  }
  if (obligation.applicability === "when-assertion-values-declared") {
    return failures.some((failure) => failure.assertions.length > 0
      || failure.messages.some((message) => /expected|received|actual|assertion|want|got/i.test(message)));
  }
  if (obligation.applicability === "when-referenced") {
    return failures.some((failure) => failure.citations.length > 0);
  }
  return true;
}

function satisfied(
  analysis: OriginalAnalysis,
  obligation: GapObligation,
  failure: NonNullable<OriginalAnalysis["projection"]>["diagnostics"]["sources"][number]["failures"][number] | undefined,
): { status: "present" | "partial" | "absent"; referenceIds: string[] } {
  const kind = obligationKind(obligation);
  const candidates = failure === undefined ? relevantFailures(analysis, obligation) : [failure];
  const referenceIds = candidates.flatMap((candidate) => [candidate.failureId, ...candidate.evidenceIds]);
  if (kind === "assertion") {
    const complete = candidates.some((candidate) => candidate.assertions.some(({ expected, actual }) => expected.length > 0 && actual.length > 0));
    const partial = candidates.some((candidate) => candidate.messages.some((message) => /expected|received|actual|assertion|want|got/i.test(message)));
    return { status: complete ? "present" : partial ? "partial" : "absent", referenceIds };
  }
  if (kind === "cause") {
    const present = candidates.some((candidate) =>
      candidate.nestedCauses.length > 0
      || candidate.causalSignals.some(({ kind }) =>
        kind === "nested-cause"
        || kind === "compiler-diagnostic"
        || kind === "infrastructure-cause"));
    const declared = candidates.some((candidate) => candidate.messages.some((message) => /caused by|inner|nested|root cause/i.test(message)));
    return { status: present ? "present" : declared ? "partial" : "absent", referenceIds };
  }
  if (kind === "source") {
    const present = candidates.some((candidate) => sourceHasNamedArtifact(analysis, candidate));
    return { status: present ? "present" : "absent", referenceIds };
  }
  if (kind === "signal") {
    const present = candidates.some((candidate) => candidate.messages.length > 0 || candidate.exceptionTypes.length > 0);
    return { status: present ? "present" : "absent", referenceIds };
  }
  if (kind === "command") {
    const present = (analysis.projection?.diagnostics.sources ?? []).some((source) => source.command !== null);
    return { status: present ? "present" : "absent", referenceIds };
  }
  return { status: candidates.length > 0 ? "present" : "absent", referenceIds };
}

function evaluateMissingEvidence(
  analysis: OriginalAnalysis,
  obligations: readonly GapObligation[],
): { evaluation: CqEvaluation; findings: Finding[] } {
  const findings: Finding[] = [];
  const references: string[] = [];
  for (const obligation of obligations) {
    const failures = relevantFailures(analysis, obligation);
    if (!isApplicable(obligation, failures)) continue;
    const candidates = obligation.failureScope === "failure" && failures.length > 0 ? failures : [undefined];
    for (const failure of candidates) {
      const result = satisfied(analysis, obligation, failure);
      references.push(...result.referenceIds);
      if (result.status === "present") continue;
      const citations = failure === undefined
        ? analysis.citations.slice(0, 8)
        : failureCitations(analysis, failure.failureId).slice(0, 8);
      if (citations.length === 0) continue;
      const scope = failure === undefined ? "the captured workflow" : failure.failureId;
      const sourceId = failure?.sourceId ?? citations[0]?.artifactId;
      findings.push(FindingSchema.parse({
        findingId: `gap-cq06-${obligation.requirementId}-${(failure?.failureId ?? "workflow").replace(/[^A-Za-z0-9._-]/g, "-")}`,
        detectorId: "CQ-06",
        category: "gap",
        authority: "deterministic",
        requirementId: obligation.requirementId,
        factKind: null,
        failure: failure === undefined || sourceId === undefined ? null : { failureId: failure.failureId, sourceId },
        citations,
        evidenceCoverage: result.status === "partial" ? "partial" : "absent",
        suggestedNextEvidence: [
          result.status === "partial"
            ? `Provide the remaining ${obligation.description.toLowerCase()} for ${scope}.`
            : `Provide ${obligation.description.toLowerCase()} for ${scope}.`,
        ],
      }));
    }

  }
  const outcome = findings.length > 0 ? "detected" : "not-detected";
  const boundedFindings = findings.slice(0, 128);
  return {
    evaluation: CqEvaluationSchema.parse({
      detectorId: "CQ-06",
      detectorVersion: "gap-v1",
      category: "gap",
      outcome,
      reasonCodes: findings.length > 0 ? ["workflow-obligation-missing"] : ["workflow-obligations-present"],
      findingIds: boundedFindings.slice(0, 64).map(({ findingId }) => findingId),
      observedFactReferences: [...new Set(references)].slice(0, 128),
      appliedTransformationIds: [],
    }),
    findings: boundedFindings,
  };
}

function obligationsFor(
  analysis: OriginalAnalysis,
  evidenceContract: EvidenceContract | null | undefined,
  classificationEnvelope: PipelineClassificationEnvelope | undefined,
): readonly GapObligation[] {
  if (evidenceContract === undefined || evidenceContract === null) {
    return defaultObligations(analysis);
  }
  const requirements = EvidenceContractSchema.parse(evidenceContract).requirements;
  if (classificationEnvelope?.routing.kind !== "ci-failure"
    || analysis.routing !== "ci-failure"
    || requirements.some(({ requirementId }) => requirementId === "implicated-source")) {
    return requirements;
  }
  const implicatedSource = defaultObligations(analysis).find(({ requirementId }) => requirementId === "implicated-source");
  return implicatedSource === undefined ? requirements : [...requirements, implicatedSource];
}

export function evaluateGap(input: GapInput): GapResult {
  const before = input.noise;
  NoiseResultSchema.parse(input.noise);
  const noise = before;
  const analysis = input.originalAnalysis;
  const completeness = analysis.projection?.completeness;

  if (completeness === undefined || completeness.sources.length === 0) {
    const cq06 = evaluateMissingEvidence(
      analysis,
      obligationsFor(analysis, input.evidenceContract, input.classificationEnvelope),
    );
    return {
      noise,
      observations: [],
      gapEvaluations: [CqEvaluationSchema.parse({
        detectorId: "CQ-03",
        detectorVersion: "gap-v1",
        category: "gap",
        outcome: "insufficient-evidence",
        reasonCodes: ["original-completeness-unavailable"],
        findingIds: [],
        observedFactReferences: [],
        appliedTransformationIds: [],
      }), cq06.evaluation],
      gapFindings: cq06.findings,
    };
  }

  const observations = completeness.sources.map((source) => evaluateSource(analysis, source));
  const sourceObservations: GapSourceObservation[] = completeness.sources.map((source) => {
    const diagnostics = analysis.projection?.diagnostics.sources.find(({ sourceId }) => sourceId === source.sourceId);
    return {
      sourceId: source.sourceId,
      originalCapture: source.status,
      deliveredView: "available",
      parserCoverage: diagnostics === undefined
        ? "unknown"
        : diagnostics.supported && diagnostics.complete
          ? "supported"
          : diagnostics.supported
            ? "partial"
            : "unknown",
      taskSufficiency: analysis.projection?.missingFacts.status === "available" ? "available" : "unavailable",
      evidenceOrigin: sourceEvidenceOrigin(analysis, source.sourceId, source.status),
    };
  });
  const outcome = observations.some(({ outcome }) => outcome === "detected")
    ? "detected"
    : observations.some(({ outcome }) => outcome === "insufficient-evidence")
      ? "insufficient-evidence"
      : "not-detected";
  const findings = observations.flatMap(({ finding }) => finding === undefined ? [] : [finding]);
  const reasonCodes = [...new Set(observations.flatMap(({ reasonCodes: codes }) => codes))];
  const observedFactReferences = [...new Set(observations.flatMap(({ references }) => references))];
  const cq06 = evaluateMissingEvidence(
    analysis,
    obligationsFor(analysis, input.evidenceContract, input.classificationEnvelope),
  );
  const result: GapResult = {
    noise,
    observations: sourceObservations,
    gapEvaluations: [CqEvaluationSchema.parse({
      detectorId: "CQ-03",
      detectorVersion: "gap-v1",
      category: "gap",
      outcome,
      reasonCodes,
      findingIds: findings.slice(0, 64).map(({ findingId }) => findingId),
      observedFactReferences: observedFactReferences.slice(0, 128),
      appliedTransformationIds: [],
    }), cq06.evaluation],
    gapFindings: [...findings, ...cq06.findings],
  };

  if (result.noise !== before
    || result.noise.reducedTextHash !== before.reducedTextHash
    || JSON.stringify(result.noise) !== JSON.stringify(before)) {
    throw new Error("CQ-03 Gap stage mutated the Noise result.");
  }
  return result;
}

export const optimizeGap = evaluateGap;
