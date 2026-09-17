import {
  BinaryWorkflowClassificationSchema,
  PipelinePolicyIdentitySchema,
  type BinaryWorkflowClassification,
  type ClassificationInput,
  type ExplicitSourceScope,
} from "@context-overflow/core";
import { classifyWorkflow } from "@context-overflow/classifiers";
import {
  optimizePipeline,
  optimizePipelineFromPreparation,
  type OptimizationCompositionInput,
} from "@context-overflow/reducer";
import type { ValidatedPreparation } from "@context-overflow/reducer";
import type { ReviewStore } from "@context-overflow/retrieval";
import type { ContextPipelineDependencies } from "./context-pipeline.js";
import { passThroughProtect } from "./stages/protect.js";
import { passThroughVerify } from "./stages/verify.js";
import { scoreWithLegacySufficiency } from "./legacy-score.js";

export const BINARY_PIPELINE_POLICY = PipelinePolicyIdentitySchema.parse({
  classifierVersion: "binary-workflow-rules-v1",
  analysisVersion: "analysis-v1",
  reductionPolicy: { id: "reversible", version: "v1" },
  protectionVersion: "passthrough-v1",
  verificationVersion: "passthrough-v1",
});

export interface ReviewPipelineDependencyOptions {
  readonly scope?: ExplicitSourceScope;
  readonly classification?: BinaryWorkflowClassification;
  readonly preparation?: ValidatedPreparation;
}

export function createReviewPipelineDependencies(
  store: ReviewStore,
  options: ReviewPipelineDependencyOptions = {},
): ContextPipelineDependencies {
  return {
    classifier: {
      async classify(input: ClassificationInput, cancellation) {
        cancellation.signal.throwIfAborted();
        if (options.classification !== undefined) {
          return BinaryWorkflowClassificationSchema.parse(options.classification);
        }
        const classification = classifyWorkflow({
          request: input.task,
          sources: input.intake.sources.map(({ artifact }) => ({
            id: artifact.id,
            name: artifact.name,
            content: artifact.content,
            hash: artifact.hash,
          })),
        });
        cancellation.signal.throwIfAborted();
        return BinaryWorkflowClassificationSchema.parse(classification);
      },
    },
    optimizer: {
      async optimize(input, cancellation) {
        cancellation.signal.throwIfAborted();
        const compositionInput: OptimizationCompositionInput = {
          ...input,
          store,
          ...(options.scope === undefined ? {} : { scope: options.scope }),
        };
        const result = options.preparation === undefined
          ? await optimizePipeline(compositionInput, { signal: cancellation.signal })
          : await optimizePipelineFromPreparation(compositionInput, options.preparation);
        cancellation.signal.throwIfAborted();
        return result;
      },
    },
    protector: { protect: passThroughProtect },
    verifier: { verify: passThroughVerify },
    score: { score: scoreWithLegacySufficiency },
  };
}
