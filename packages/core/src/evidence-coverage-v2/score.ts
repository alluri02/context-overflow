import type {
  EvidenceCoverageV2ParameterResult,
  NormalizedEvidenceCoverageV2Assessment,
} from "./contracts.js";
import { evidenceCoverageV2Registry } from "./profiles.js";
import type { EvidenceCoverageV2Registry } from "./registry.js";

function roundToTwo(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export interface EvidenceCoverageV2Score {
  readonly coverage: number;
  readonly earnedUnits: number;
  readonly possibleUnits: number;
  readonly applicableWeight: number;
  readonly parameters: readonly EvidenceCoverageV2ParameterResult[];
  readonly hasConflicts: boolean;
}

export function scoreEvidenceCoverageV2(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  registry: EvidenceCoverageV2Registry = evidenceCoverageV2Registry,
): EvidenceCoverageV2Score {
  const profile = registry.profile(assessment.workflow);
  const evaluations = new Map<string, ReturnType<ReturnType<typeof registry.parameter>["evaluate"]>>();
  let applicableWeight = 0;
  let earnedUnits = 0;
  let hasConflicts = false;

  for (const configured of profile.parameters) {
    const evaluation = registry.parameter(configured.id).evaluate({ assessment });
    if (evaluation.parameter.id !== configured.id) {
      throw new Error(
        `Parameter strategy "${configured.id}" returned result "${evaluation.parameter.id}".`,
      );
    }
    evaluations.set(configured.id, evaluation);
    if (!evaluation.applicable) {
      if (configured.applicability !== "optional") {
        throw new Error(
          `Parameter "${configured.id}" is required by profile "${profile.id}" and cannot be not-applicable.`,
        );
      }
      continue;
    }
    applicableWeight += configured.weight;
    earnedUnits += configured.weight * evaluation.multiplierUnits;
    hasConflicts ||= evaluation.conflict;
  }
  if (applicableWeight === 0) {
    throw new Error(`Evidence-coverage profile "${profile.id}" has no applicable parameters.`);
  }
  const possibleUnits = applicableWeight * 2;
  const rows = profile.parameters.map((configured): EvidenceCoverageV2ParameterResult => {
    const definition = registry.parameter(configured.id);
    const evaluation = evaluations.get(configured.id);
    if (evaluation === undefined) {
      throw new Error(`Parameter strategy "${configured.id}" was not evaluated.`);
    }
    const parameterScore = definition.score({
      parameter: evaluation.parameter,
      evaluation,
      baseWeight: configured.weight,
      applicableWeight,
    });
    return Object.freeze({
      ...evaluation.parameter,
      supportingProvenanceIds: [...evaluation.parameter.supportingProvenanceIds],
      supportingEvidenceIds: [...evaluation.parameter.supportingEvidenceIds],
      label: definition.label,
      definition: definition.definition,
      baseWeight: configured.weight,
      normalizedWeight: parameterScore.normalizedWeight,
      earnedPoints: parameterScore.earnedPoints,
      conflict: evaluation.conflict,
    });
  });
  return Object.freeze({
    coverage: roundToTwo(earnedUnits / possibleUnits * 100),
    earnedUnits,
    possibleUnits,
    applicableWeight,
    parameters: Object.freeze(rows),
    hasConflicts,
  });
}

export function coverageMeetsThreshold(score: EvidenceCoverageV2Score, threshold: number): boolean {
  return score.earnedUnits * 100 >= threshold * score.possibleUnits;
}
