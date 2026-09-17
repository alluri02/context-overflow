export { taskIntentParameter } from "./task-intent.js";
export { observedFailureParameter } from "./observed-failure.js";
export { failureLocusParameter } from "./failure-locus.js";
export { causalChainParameter } from "./causal-chain.js";
export { evidenceCompletenessParameter } from "./evidence-completeness.js";
export { evidenceConsistencyParameter } from "./evidence-consistency.js";
export { runRelevanceParameter } from "./run-relevance.js";
export { eventSequenceParameter } from "./event-sequence.js";
export { primaryFailurePointResolutionParameter } from "./primary-failure-point-resolution.js";
export { dependencyContextCoverageParameter } from "./dependency-context-coverage.js";
export { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
export type {
  EvidenceCoverageV2GateEvaluation,
  EvidenceCoverageV2MandatoryGate,
  EvidenceCoverageV2ParameterEvaluation,
  EvidenceCoverageV2ParameterEvaluationContext,
  EvidenceCoverageV2ParameterScore,
  EvidenceCoverageV2ParameterScoreContext,
  EvidenceCoverageV2ParameterStrategy,
} from "./types.js";

import { causalChainParameter } from "./causal-chain.js";
import { dependencyContextCoverageParameter } from "./dependency-context-coverage.js";
import { eventSequenceParameter } from "./event-sequence.js";
import { evidenceCompletenessParameter } from "./evidence-completeness.js";
import { evidenceConsistencyParameter } from "./evidence-consistency.js";
import { failureLocusParameter } from "./failure-locus.js";
import { observedFailureParameter } from "./observed-failure.js";
import { primaryFailurePointResolutionParameter } from "./primary-failure-point-resolution.js";
import { runRelevanceParameter } from "./run-relevance.js";
import { taskIntentParameter } from "./task-intent.js";

export const EVIDENCE_COVERAGE_V2_PARAMETERS = Object.freeze([
  taskIntentParameter,
  observedFailureParameter,
  failureLocusParameter,
  causalChainParameter,
  evidenceCompletenessParameter,
  evidenceConsistencyParameter,
  runRelevanceParameter,
  eventSequenceParameter,
  primaryFailurePointResolutionParameter,
  dependencyContextCoverageParameter,
]);
