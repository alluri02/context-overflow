import {
  type AuthorizedSourceComparison,
  type ExplicitSourceScope,
  type IntakeOutput,
  type ProjectionBinding,
  type ReductionOptions,
} from "@context-overflow/core";
import type { ReviewStore } from "@context-overflow/retrieval";
import {
  BINARY_PIPELINE_POLICY as SHARED_BINARY_PIPELINE_POLICY,
  createReviewPipelineDependencies,
  prepareReviewPipeline,
} from "@context-overflow/review";
import type {
  ContextPipelineDependencies,
  ContextPipelineProjectionFactory,
  EvidenceCoverageV2Ports,
  EvidenceRetrievalCapability,
  ValidatedReview,
} from "@context-overflow/review";
import type { LocalFileScope } from "@context-overflow/intake";
import { createConfiguredSourceResolver } from "./evidence-coverage/configured-source-resolver.js";
import { pluginRunIdentityProviders } from "./evidence-coverage/run-identity.js";

export const BINARY_PIPELINE_POLICY = SHARED_BINARY_PIPELINE_POLICY;

export interface PluginPipelinePreparationOptions {
  readonly projection?: ProjectionBinding;
  readonly projectionFactory?: ContextPipelineProjectionFactory;
  readonly exactSourceBlocks?: readonly string[];
  readonly authorizedSourceComparisons?: readonly AuthorizedSourceComparison[];
  readonly scope?: ExplicitSourceScope;
  readonly reductionOptions?: ReductionOptions;
  readonly anchorCaseHandle?: string;
  readonly evidenceCoverage?: EvidenceCoverageV2Ports;
}

export function createPluginPipelineDependencies(
  store: ReviewStore,
  scope?: ExplicitSourceScope,
): ContextPipelineDependencies {
  return createReviewPipelineDependencies(store, { ...(scope === undefined ? {} : { scope }) });
}

export interface PluginPipelinePreparationInput {
  readonly store: ReviewStore;
  readonly intake: IntakeOutput;
  readonly options: PluginPipelinePreparationOptions;
  readonly signal?: AbortSignal;
}

export function createPluginEvidenceCoveragePorts(
  intake: IntakeOutput,
  options: {
    readonly retrievalCapability?: EvidenceRetrievalCapability;
    readonly sourceScope?: LocalFileScope;
  } = {},
): EvidenceCoverageV2Ports {
  return {
    runIdentityProviders: pluginRunIdentityProviders,
    ...(options.sourceScope === undefined
      ? {}
      : { primarySourceResolver: createConfiguredSourceResolver(intake, options.sourceScope) }),
    ...(options.retrievalCapability === undefined
      ? {}
      : { retrievalCapability: options.retrievalCapability }),
  };
}

export async function preparePipelineReview(
  input: PluginPipelinePreparationInput,
): Promise<ValidatedReview> {
  return prepareReviewPipeline({
    ...input,
    options: {
      ...input.options,
      evidenceCoverage: input.options.evidenceCoverage
        ?? createPluginEvidenceCoveragePorts(input.intake),
    },
  });
}
