import {
  CqEvaluationSchema,
  FindingSchema,
  NoiseResultSchema,
  OriginalAnalysisSchema,
  type CqEvaluation,
  type Finding,
  type NoiseResult,
  type OriginalAnalysis,
  SourceReferenceSchema,
} from "@context-overflow/core";

export interface ConflictInput {
  readonly originalAnalysis: OriginalAnalysis;
  readonly noise: NoiseResult;
}

export interface ConflictObservation {
  readonly status: "equal" | "mismatch" | "not-compared" | "unavailable" | "malformed";
  readonly captured: { readonly sourceId: string; readonly hash: string };
  readonly current: { readonly sourceId: string; readonly hash: string };
  readonly capturedFacts: { readonly revision: string | null; readonly environment: Readonly<Record<string, string>> | null };
  readonly currentFacts: { readonly revision: string | null; readonly environment: Readonly<Record<string, string>> | null };
  readonly reason?: string;
}

export interface ConflictResult {
  readonly noise: NoiseResult;
  readonly observations: readonly ConflictObservation[];
  readonly conflictEvaluations: readonly [CqEvaluation];
  readonly conflictFindings: readonly Finding[];
}

function citationsFor(analysis: OriginalAnalysis, sourceId: string) {
  return analysis.citations
    .filter((citation) => citation.artifactId === sourceId)
    .map((citation) => SourceReferenceSchema.parse(citation));
}

function findingFor(
  analysis: OriginalAnalysis,
  observation: ConflictObservation,
  index: number,
): Finding | undefined {
  if (observation.status === "equal") return undefined;
  const citations = citationsFor(analysis, observation.captured.sourceId);
  if (citations.length === 0) return undefined;
  const detected = observation.status === "mismatch";
  return FindingSchema.parse({
    findingId: `conflict-cq07-${observation.captured.sourceId}-${index + 1}`,
    detectorId: "CQ-07",
    category: "conflict",
    authority: "deterministic",
    requirementId: null,
    factKind: detected ? "source-freshness-mismatch" : "source-freshness-comparison",
    failure: null,
    citations,
    evidenceCoverage: detected ? "present" : "unknown",
    suggestedNextEvidence: detected
      ? ["Provide an authorized comparison for the intended current source revision before relying on the captured snapshot."]
      : ["Provide an authorized source comparison; a review binding alone does not establish freshness."],
  });
}

function evaluateObservation(
  analysis: OriginalAnalysis,
  observation: ConflictObservation,
  index: number,
): { outcome: CqEvaluation["outcome"]; reasonCode: string; finding?: Finding; references: string[] } {
  const finding = findingFor(analysis, observation, index);
  const references = [observation.captured.sourceId, observation.current.sourceId];
  switch (observation.status) {
    case "equal":
      return { outcome: "not-detected", reasonCode: "authorized-source-match", ...(finding === undefined ? {} : { finding }), references };
    case "mismatch":
      return { outcome: "detected", reasonCode: "authorized-source-mismatch", ...(finding === undefined ? {} : { finding }), references };
    case "not-compared":
      return { outcome: "insufficient-evidence", reasonCode: "source-comparison-not-compared", ...(finding === undefined ? {} : { finding }), references };
    case "unavailable":
      return { outcome: "insufficient-evidence", reasonCode: "source-comparison-unavailable", ...(finding === undefined ? {} : { finding }), references };
    case "malformed":
      return { outcome: "error", reasonCode: "source-comparison-malformed", ...(finding === undefined ? {} : { finding }), references };
  }
}

export function evaluateConflict(input: ConflictInput): ConflictResult {
  NoiseResultSchema.parse(input.noise);
  const noise = input.noise;
  const analysis = OriginalAnalysisSchema.parse(input.originalAnalysis);
  const observations = (analysis.authorizedSourceComparisons ?? []) as readonly ConflictObservation[];
  const evaluated = observations.map((observation, index) => evaluateObservation(analysis, observation, index));
  const findings = evaluated.flatMap(({ finding }) => finding === undefined ? [] : [finding]);
  const outcome = evaluated.some(({ outcome }) => outcome === "error")
    ? "error"
    : evaluated.some(({ outcome }) => outcome === "detected")
      ? "detected"
      : evaluated.some(({ outcome }) => outcome === "insufficient-evidence")
        ? "insufficient-evidence"
        : evaluated.length > 0 ? "not-detected" : "insufficient-evidence";
  const reasonCodes = evaluated.length === 0
    ? ["source-comparison-not-supplied"]
    : [...new Set(evaluated.map(({ reasonCode }) => reasonCode))];
  const result: ConflictResult = {
    noise,
    observations,
    conflictEvaluations: [CqEvaluationSchema.parse({
      detectorId: "CQ-07",
      detectorVersion: "conflict-v1",
      category: "conflict",
      outcome,
      reasonCodes,
      findingIds: findings.map(({ findingId }) => findingId),
      observedFactReferences: [...new Set(evaluated.flatMap(({ references }) => references))],
      appliedTransformationIds: [],
    })],
    conflictFindings: findings,
  };
  if (result.noise !== input.noise || JSON.stringify(result.noise) !== JSON.stringify(input.noise)) {
    throw new Error("CQ-07 Conflict stage mutated the Noise result.");
  }
  return result;
}

export const optimizeConflict = evaluateConflict;
