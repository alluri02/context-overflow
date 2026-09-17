import {
  type AuthorizedSourceComparison,
  type ClassificationInput,
  type ExplicitSourceScope,
  type IntakeOutput,
  type ProjectionBinding,
} from "@context-overflow/core";
import type { ReviewStore } from "@context-overflow/retrieval";
import {
  BINARY_PIPELINE_POLICY as SHARED_BINARY_PIPELINE_POLICY,
  createReviewPipelineDependencies,
  runContextPipeline,
  startPipelineReview,
} from "@context-overflow/review";
import type {
  ContextPipelineDependencies,
  ContextPipelineProjectionFactory,
  ContextPipelineAssessment,
  ValidatedReview,
} from "@context-overflow/review";

export const BINARY_PIPELINE_POLICY = SHARED_BINARY_PIPELINE_POLICY;

export interface PluginPipelinePreparationOptions {
  readonly projection?: ProjectionBinding;
  readonly projectionFactory?: ContextPipelineProjectionFactory;
  readonly exactSourceBlocks?: readonly string[];
  readonly authorizedSourceComparisons?: readonly AuthorizedSourceComparison[];
  readonly scope?: ExplicitSourceScope;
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

export async function preparePipelineReview(
  input: PluginPipelinePreparationInput,
): Promise<ValidatedReview> {
  const sourceTypes = Object.fromEntries(
    input.intake.sources.map(({ artifact }) => [artifact.id, artifact.type]),
  );
  const classificationInput: ClassificationInput = {
    intake: input.intake,
    task: input.intake.request,
    sourceTypes,
  };
  let published: ValidatedReview | undefined;
  const dependencies = createPluginPipelineDependencies(input.store, input.options.scope);
  const assessment: ContextPipelineAssessment = await runContextPipeline(
    {
      classificationInput,
      currentPolicy: BINARY_PIPELINE_POLICY,
      ...(input.options.projection === undefined ? {} : { projection: input.options.projection }),
      ...(input.options.projectionFactory === undefined
        ? {}
        : { projectionFactory: input.options.projectionFactory }),
      ...(input.options.exactSourceBlocks === undefined ? {} : { exactSourceBlocks: input.options.exactSourceBlocks }),
      ...(input.options.authorizedSourceComparisons === undefined
        ? {}
        : { authorizedSourceComparisons: input.options.authorizedSourceComparisons }),
    },
    {
      ...dependencies,
      publisher: {
        async publish(value, cancellation) {
          published = await startPipelineReview(input.store, value, cancellation.signal);
        },
      },
    },
    { signal: input.signal ?? new AbortController().signal },
  );
  if (published === undefined) {
    throw new Error(`Pipeline assessment ${assessment.digest} was not published.`);
  }
  return published;
}
