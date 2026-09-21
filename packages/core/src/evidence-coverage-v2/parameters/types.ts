import type {
  EvidenceCoverageV2ParameterAssessment,
  EvidenceCoverageV2ParameterId,
  EvidenceCoverageV2ParameterResult,
  EvidenceCoverageV2Workflow,
  NormalizedEvidenceCoverageV2Assessment,
} from "../contracts.js";

export interface EvidenceCoverageV2ParameterEvaluationContext {
  readonly assessment: NormalizedEvidenceCoverageV2Assessment;
}

export interface EvidenceCoverageV2ParameterEvaluation {
  readonly parameter: EvidenceCoverageV2ParameterAssessment;
  readonly applicable: boolean;
  readonly multiplierUnits: 0 | 1 | 2;
  readonly conflict: boolean;
}

export interface EvidenceCoverageV2ParameterScoreContext {
  readonly parameter: EvidenceCoverageV2ParameterAssessment;
  readonly evaluation: EvidenceCoverageV2ParameterEvaluation;
  readonly baseWeight: number;
  readonly applicableWeight: number;
}

export type EvidenceCoverageV2ParameterScore = Pick<
  EvidenceCoverageV2ParameterResult,
  "normalizedWeight" | "earnedPoints"
>;

export interface EvidenceCoverageV2ParameterStrategy {
  readonly id: EvidenceCoverageV2ParameterId;
  readonly label: string;
  readonly definition: string;
  readonly profiles: Partial<Readonly<Record<EvidenceCoverageV2Workflow, {
    readonly weight: number;
    readonly applicability: "required" | "optional";
  }>>>;
  evaluate(context: EvidenceCoverageV2ParameterEvaluationContext): EvidenceCoverageV2ParameterEvaluation;
  score(context: EvidenceCoverageV2ParameterScoreContext): EvidenceCoverageV2ParameterScore;
}
