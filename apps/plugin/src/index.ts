export { handoffCommand } from "./cli.js";
export { PluginError, publicError } from "./errors.js";
export { approvedHandoff } from "./handoff.js";
export type { FreshContextAdapter } from "./handoff.js";
export { HandoffSchema, HandoffResultSchema } from "./contracts.js";
export { CopilotAdapter } from "./copilot.js";
export { COPILOT_MEASUREMENT_SUPPORT } from "./measurement.js";
export type { CopilotMeasuredResult, CopilotUsage, CopilotUsageUnavailableReason } from "./measurement.js";
export {
  LocalTelemetryConfigSchema,
  localTelemetryPaths,
  readLocalTelemetryConfig,
  configureLocalTelemetry,
  resolveAutomaticPasteTelemetryConfig,
} from "./telemetry-config.js";
export type {
  LocalTelemetryConfig,
  LocalTelemetryPathsOptions,
} from "./telemetry-config.js";
export {
  BINARY_PIPELINE_POLICY,
  createPluginEvidenceCoveragePorts,
  createPluginPipelineDependencies,
  preparePipelineReview,
} from "./pipeline-composition.js";
export type {
  PluginPipelinePreparationInput,
  PluginPipelinePreparationOptions,
} from "./pipeline-composition.js";
export { createConfiguredSourceResolver } from "./evidence-coverage/configured-source-resolver.js";
