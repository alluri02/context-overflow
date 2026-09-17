export {
  calculatePipelineEvidenceCoverageV2,
  createEvidenceCoverageFactProviderRegistry,
} from "./coordinator.js";
export type {
  PipelineEvidenceCoverageAdapterContext,
  PipelineEvidenceCoverageV2Input,
} from "./pipeline-adapter.js";
export {
  EvidenceCoverageFactProviderRegistry,
} from "./provider-registry.js";
export type { EvidenceCoverageFactProvider } from "./provider-registry.js";
export type {
  DependencyResolution,
  DependencyResolverInput,
  DependencyResolverPort,
  EvidenceCoverageV2Ports,
  EvidenceRetrievalCapability,
  EvidenceRetrievalCapabilityInput,
  PrimarySourceResolution,
  PrimarySourceResolverInput,
  PrimarySourceResolverPort,
  RunIdentity,
  RunIdentityInput,
  RunIdentityProvider,
} from "./ports.js";
export {
  BUILT_IN_RUN_IDENTITY_PROVIDERS,
  azurePipelinesRunIdentityProvider,
  genericRunIdentityProvider,
  githubActionsRunIdentityProvider,
  jenkinsRunIdentityProvider,
  resolveRunIdentity,
} from "./run-identity/index.js";
