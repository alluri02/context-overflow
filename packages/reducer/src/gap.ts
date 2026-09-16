import {
  CqEvaluationSchema,
  FindingSchema,
  NoiseResultSchema,
  type CqEvaluation,
  type Finding,
  type NoiseResult,
  type OriginalAnalysis,
} from "@context-overflow/core";

export interface GapInput {
  readonly originalAnalysis: OriginalAnalysis;
  readonly noise: NoiseResult;
}

export interface GapResult {
  readonly noise: NoiseResult;
  readonly observations: readonly GapSourceObservation[];
  readonly gapEvaluations: readonly [CqEvaluation];
  readonly gapFindings: readonly Finding[];
}

export interface GapSourceObservation {
  readonly sourceId: string;
  readonly originalCapture: "complete" | "truncated" | "unknown";
  readonly deliveredView: "available";
  readonly parserCoverage: "supported" | "partial" | "unknown";
  readonly taskSufficiency: "available" | "unavailable";
}

function sourceCitations(analysis: OriginalAnalysis, sourceId: string) {
  return analysis.citations.filter((citation) => citation.artifactId === sourceId);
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

export function evaluateGap(input: GapInput): GapResult {
  const before = input.noise;
  NoiseResultSchema.parse(input.noise);
  const noise = before;
  const analysis = input.originalAnalysis;
  const completeness = analysis.projection?.completeness;

  if (completeness === undefined || completeness.sources.length === 0) {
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
      })],
      gapFindings: [],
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
  const result: GapResult = {
    noise,
    observations: sourceObservations,
    gapEvaluations: [CqEvaluationSchema.parse({
      detectorId: "CQ-03",
      detectorVersion: "gap-v1",
      category: "gap",
      outcome,
      reasonCodes,
      findingIds: findings.map(({ findingId }) => findingId),
      observedFactReferences,
      appliedTransformationIds: [],
    })],
    gapFindings: findings,
  };

  if (result.noise !== before
    || result.noise.reducedTextHash !== before.reducedTextHash
    || JSON.stringify(result.noise) !== JSON.stringify(before)) {
    throw new Error("CQ-03 Gap stage mutated the Noise result.");
  }
  return result;
}

export const optimizeGap = evaluateGap;
