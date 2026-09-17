import type {
  EvidenceCoverageV2ParameterResult,
  NormalizedEvidenceCoverageV2Assessment,
} from "./contracts.js";
import { evidenceCoverageV2Registry } from "./profiles.js";
import type { EvidenceCoverageV2ProfileDefinition, EvidenceCoverageV2Registry } from "./registry.js";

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

function validateParameterSet(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  profile: EvidenceCoverageV2ProfileDefinition,
): void {
  const expected = new Set(profile.parameters.map(({ id }) => id));
  const supplied = new Set(assessment.parameters.map(({ id }) => id));
  const missing = [...expected].filter((id) => !supplied.has(id));
  const extra = [...supplied].filter((id) => !expected.has(id));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error([
      `Optimizer assessment parameters do not match profile "${profile.id}".`,
      missing.length === 0 ? "" : ` Missing: ${missing.join(", ")}.`,
      extra.length === 0 ? "" : ` Unexpected: ${extra.join(", ")}.`,
    ].join(""));
  }
}

export function scoreEvidenceCoverageV2(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  registry: EvidenceCoverageV2Registry = evidenceCoverageV2Registry,
): EvidenceCoverageV2Score {
  const profile = registry.profile(assessment.workflow);
  validateParameterSet(assessment, profile);
  const byId = new Map(assessment.parameters.map((parameter) => [parameter.id, parameter]));
  const evaluations = new Map<string, ReturnType<ReturnType<typeof registry.parameter>["evaluate"]>>();
  let applicableWeight = 0;
  let earnedUnits = 0;
  let hasConflicts = false;

  for (const configured of profile.parameters) {
    const parameter = byId.get(configured.id);
    if (parameter === undefined) {
      throw new Error(`Optimizer assessment is missing parameter "${configured.id}".`);
    }
    const evaluation = registry.parameter(configured.id).evaluate({ assessment, parameter });
    evaluations.set(configured.id, evaluation);
    if (!evaluation.applicable) {
      if (configured.applicability !== "optional") {
        throw new Error(`Parameter "${configured.id}" is required by profile "${profile.id}" and cannot be not-applicable.`);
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
    const assessmentRow = byId.get(configured.id);
    if (assessmentRow === undefined) {
      throw new Error(`Optimizer assessment is missing parameter "${configured.id}".`);
    }
    const definition = registry.parameter(configured.id);
    const evaluation = evaluations.get(configured.id);
    if (evaluation === undefined) {
      throw new Error(`Parameter strategy "${configured.id}" was not evaluated.`);
    }
    const parameterScore = definition.score({
      parameter: assessmentRow,
      evaluation,
      baseWeight: configured.weight,
      applicableWeight,
    });
    return {
      ...assessmentRow,
      label: definition.label,
      definition: definition.definition,
      baseWeight: configured.weight,
      normalizedWeight: parameterScore.normalizedWeight,
      earnedPoints: parameterScore.earnedPoints,
      conflict: evaluation.conflict,
    };
  });
  return Object.freeze({
    coverage: roundToTwo(earnedUnits / possibleUnits * 100),
    earnedUnits,
    possibleUnits,
    applicableWeight,
    parameters: Object.freeze(rows.map((row) => Object.freeze(row))),
    hasConflicts,
  });
}

export function coverageMeetsThreshold(score: EvidenceCoverageV2Score, threshold: number): boolean {
  return score.earnedUnits * 100 >= threshold * score.possibleUnits;
}
