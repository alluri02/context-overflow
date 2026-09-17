export { deriveTaskIntentFact, taskIntentParameter } from "./task-intent.js";
export { deriveObservedFailureFact, observedFailureParameter } from "./observed-failure.js";
export { deriveFailureLocusFact, failureLocusParameter } from "./failure-locus.js";
export { deriveCausalChainFact, causalChainParameter } from "./causal-chain.js";
export { deriveEvidenceCompletenessFact, evidenceCompletenessParameter } from "./evidence-completeness.js";
export { deriveEvidenceConsistencyFact, evidenceConsistencyParameter } from "./evidence-consistency.js";
export { deriveRunRelevanceFact, runRelevanceParameter } from "./run-relevance.js";
export { deriveEventSequenceFact, eventSequenceParameter } from "./event-sequence.js";
export {
  derivePrimaryFailurePointFact,
  primaryFailurePointResolutionParameter,
} from "./primary-failure-point-resolution.js";
export {
  deriveDependencyContextFact,
  dependencyContextCoverageParameter,
} from "./dependency-context-coverage.js";
export { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
export type {
  EvidenceCoverageV2ParameterEvaluation,
  EvidenceCoverageV2ParameterEvaluationContext,
  EvidenceCoverageV2ParameterScore,
  EvidenceCoverageV2ParameterScoreContext,
  EvidenceCoverageV2ParameterStrategy,
} from "./types.js";
export type { EvidenceCoverageV2PipelineParameterContext } from "./pipeline.js";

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
