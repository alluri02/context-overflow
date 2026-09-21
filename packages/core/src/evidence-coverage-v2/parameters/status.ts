import type {
  EvidenceCoverageV2ParameterAssessment,
  EvidenceCoverageV2Status,
} from "../contracts.js";
import type {
  EvidenceCoverageV2ParameterEvaluation,
  EvidenceCoverageV2ParameterScore,
  EvidenceCoverageV2ParameterScoreContext,
} from "./types.js";

const STATUS_UNITS: Readonly<Record<EvidenceCoverageV2Status, 0 | 1 | 2>> = Object.freeze({
  satisfied: 2,
  partial: 1,
  absent: 0,
  conflicting: 0,
  "not-applicable": 0,
});

export function evaluateEvidenceCoverageStatus(
  parameter: EvidenceCoverageV2ParameterAssessment,
): EvidenceCoverageV2ParameterEvaluation {
  return Object.freeze({
    parameter,
    applicable: parameter.status !== "not-applicable",
    multiplierUnits: STATUS_UNITS[parameter.status],
    conflict: parameter.status === "conflicting",
  });
}

function roundToTwo(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function scoreEvidenceCoverageParameter(
  context: EvidenceCoverageV2ParameterScoreContext,
): EvidenceCoverageV2ParameterScore {
  if (!context.evaluation.applicable) {
    return Object.freeze({ normalizedWeight: 0, earnedPoints: 0 });
  }
  const possibleUnits = context.applicableWeight * 2;
  return Object.freeze({
    normalizedWeight: roundToTwo(context.baseWeight / context.applicableWeight * 100),
    earnedPoints: roundToTwo(
      context.baseWeight * context.evaluation.multiplierUnits / possibleUnits * 100,
    ),
  });
}
