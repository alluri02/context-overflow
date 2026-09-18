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
  ValidatedReview,
} from "@context-overflow/review";
import { createConfiguredDependencyResolver } from "./evidence-coverage/dependency-resolver.js";
import { createConfiguredSourceResolver } from "./evidence-coverage/configured-source-resolver.js";
import { pluginRunIdentityProviders } from "./evidence-coverage/run-identity.js";
import type { EvidenceRetrievalCapability } from "@context-overflow/review";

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
  options: Pick<PluginPipelinePreparationOptions, "authorizedSourceComparisons"> & {
    readonly retrievalCapability?: EvidenceRetrievalCapability;
  } = {},
): EvidenceCoverageV2Ports {
  return {
    runIdentityProviders: pluginRunIdentityProviders,
    primarySourceResolver: createConfiguredSourceResolver(
      intake,
      options.authorizedSourceComparisons,
    ),
    dependencyResolver: createConfiguredDependencyResolver(intake),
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
        ?? createPluginEvidenceCoveragePorts(input.intake, input.options),
    },
  });
}
