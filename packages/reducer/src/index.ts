export { IntegrityError, PreparationLimitError } from "./errors.js";
export { planReduction } from "./plan.js";
export type { ReductionPlan } from "./plan.js";
export { createPreparationRoot, createPipelinePreparationRoot, caseHandleFor } from "./records.js";
export { validatePreparedContext } from "./validate.js";
export {
  prepareContext, preparePipelineContext, migrateToPipelinePreparation, prepareScopedContext,
  loadPreparedContext, retrieveContent, restoreOmission, reprepareContext, persistReductionPlan,
} from "./pipeline.js";
export type { PreparationMigrationResult, RetrievalTarget, ValidatedPreparation } from "./pipeline.js";
export {
  optimize,
  optimizeNoise,
  optimizePipeline,
  prepareNoise,
  canonicalEvaluations,
} from "./optimize.js";
export type {
  NoiseInput,
  OptimizationWorker,
  OptimizationCompositionInput,
  OptimizationOptions,
  OptimizationStageAdapters,
} from "./optimize.js";
export {
  preparePipelineMutation,
  optimizePipelineFromPreparation,
} from "./pipeline-mutations.js";
export {
  evaluateConflict,
  evaluateDeterministicConflict,
  optimizeConflict,
  optimizeDeterministicConflict,
} from "./conflict.js";
export type { ConflictInput, ConflictObservation, ConflictResult, DeterministicConflictResult } from "./conflict.js";
export { evaluateGap, optimizeGap } from "./gap.js";
export type { GapInput, GapResult } from "./gap.js";
