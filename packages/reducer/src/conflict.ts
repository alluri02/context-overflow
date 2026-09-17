import {
  CqEvaluationSchema,
  FindingSchema,
  NoiseResultSchema,
  OriginalAnalysisSchema,
  type CqEvaluation,
  type Finding,
  type NoiseResult,
  type OriginalAnalysis,
  type PipelineClassificationEnvelope,
  SourceReferenceSchema,
} from "@context-overflow/core";

export interface ConflictInput {
  readonly originalAnalysis: OriginalAnalysis;
  readonly noise: NoiseResult;
  readonly classificationEnvelope?: PipelineClassificationEnvelope;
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

export interface DeterministicConflictResult {
  readonly noise: NoiseResult;
  readonly conflictEvaluations: readonly [CqEvaluation];
  readonly conflictFindings: readonly Finding[];
  readonly declarations: ReadonlyArray<NonNullable<OriginalAnalysis["projection"]>["contradictions"]["declarations"][number]>;
}

function citationsFor(analysis: OriginalAnalysis, sourceId: string) {
  return analysis.citations
    .filter((citation) => citation.artifactId === sourceId)
    .slice(0, 64)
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
      findingIds: findings.slice(0, 64).map(({ findingId }) => findingId),
      observedFactReferences: [...new Set(evaluated.flatMap(({ references }) => references))].slice(0, 128),
      appliedTransformationIds: [],
    })],
    conflictFindings: findings,
  };
  if (result.noise !== input.noise || JSON.stringify(result.noise) !== JSON.stringify(input.noise)) {
    throw new Error("CQ-07 Conflict stage mutated the Noise result.");
  }
  return result;
}

export function evaluateDeterministicConflict(input: ConflictInput): DeterministicConflictResult {
  NoiseResultSchema.parse(input.noise);
  const analysis = OriginalAnalysisSchema.parse(input.originalAnalysis);
  const declarations = analysis.projection?.contradictions.declarations ?? [];
  const bySource = new Map<string, typeof declarations>();
  for (const declaration of declarations) {
    const current = bySource.get(declaration.sourceId) ?? [];
    current.push(declaration);
    bySource.set(declaration.sourceId, current);
  }
  const confirmed = [...bySource.values()].flatMap((sourceDeclarations) => {
    const pairs: [typeof declarations[number], typeof declarations[number]][] = [];
    for (let left = 0; left < sourceDeclarations.length; left += 1) {
      for (let right = left + 1; right < sourceDeclarations.length; right += 1) {
        const first = sourceDeclarations[left]!;
        const second = sourceDeclarations[right]!;
        if (first.outcome !== second.outcome
          && first.runId !== null
          && first.runId === second.runId) {
          pairs.push([first, second]);
        }
      }
    }
    return pairs;
  });
  const unknown = [...bySource.values()].some((sourceDeclarations) => {
    const outcomes = new Set(sourceDeclarations.map(({ outcome }) => outcome));
    return outcomes.size > 1 && !confirmed.some(([first]) => first.sourceId === sourceDeclarations[0]?.sourceId);
  });
  const citations = confirmed.flatMap(([first, second]) => [
    first.citation, second.citation, ...first.scopeCitations, ...second.scopeCitations,
  ]);
  const finding = confirmed.length === 0 ? undefined : FindingSchema.parse({
    findingId: `legacy-conflict-${confirmed[0]![0].sourceId}-${confirmed[0]![0].citation.range.utf16.start}`,
    detectorId: "legacy-conflict",
    category: "conflict",
    authority: "deterministic",
    requirementId: null,
    factKind: "contradictory-declarations",
    failure: null,
    citations: [...new Map(citations.map((citation) => [
      `${citation.artifactId}:${citation.range.utf16.start}:${citation.range.utf16.end}`,
      citation,
    ])).values()],
    evidenceCoverage: "present",
    suggestedNextEvidence: ["Provide the command or run boundary that explains the incompatible outcome declarations; no outcome is selected automatically."],
  });
  const outcome = finding !== undefined ? "detected" : unknown ? "insufficient-evidence" : "not-detected";
  const reasonCodes = finding !== undefined
    ? ["same-run-contradiction"]
    : unknown ? ["contradictory-declarations-scope-unknown"] : ["no-same-run-contradiction"];
  const result = {
    noise: input.noise,
    declarations,
    conflictEvaluations: [CqEvaluationSchema.parse({
      detectorId: "legacy-conflict",
      detectorVersion: "legacy-conflict-v1",
      category: "conflict",
      outcome,
      reasonCodes,
      findingIds: finding === undefined ? [] : [finding.findingId],
      observedFactReferences: (finding === undefined ? declarations : confirmed.flatMap(([first, second]) => [first, second]))
        .map(({ declarationId }) => declarationId),
      appliedTransformationIds: [],
    })],
    conflictFindings: finding === undefined ? [] : [finding],
  } satisfies DeterministicConflictResult;
  if (result.noise !== input.noise || result.noise.reducedTextHash !== input.noise.reducedTextHash) {
    throw new Error("Deterministic Conflict stage mutated the Noise result.");
  }
  return result;
}

export const optimizeDeterministicConflict = evaluateDeterministicConflict;
export const optimizeConflict = evaluateConflict;
