import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  AssessmentBodySchema,
  EvidenceCoverageV2IdentitySchema,
  AuthorizedSourceComparisonSchema,
  BinaryWorkflowClassificationSchema,
  ClassificationInputSchema,
  OriginalAnalysisSchema,
  PipelineClassificationEnvelopeSchema,
  PipelinePolicyIdentitySchema,
  ProjectionBindingSchema,
  ProtectionResultSchema,
  SufficiencyReportSchema,
  TextSchema,
  VerificationResultSchema,
  OptimizationResultSchema,
  adaptBinaryWorkflowClassification,
  createContextAssessment,
  createPipelineClassificationEnvelope,
  type AssessmentBody,
  type AuthorizedSourceComparison,
  type ClassificationInput,
  type ContextAssessment,
  type LegacyScoreInput,
  type OptimizationInput,
  type OptimizationResult,
  type OriginalAnalysis,
  type PipelineAssessment,
  type PipelineClassificationEnvelope,
  type PipelinePolicyIdentity,
  type ProjectionBinding,
  type ProtectionResult,
  type SufficiencyReport,
  type VerificationInput,
  type VerificationResult,
  type EvidenceCoverageV2Projection,
  type EvidenceCoverageV2Identity,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";
import type { OriginalAnalysisInput } from "@context-overflow/evidence";
import { sealPipelineAssessment } from "./pipeline-assessment.js";
import type {
  CancellationToken,
  LegacyScorePort,
  OptimizerPort,
  ProtectorPort,
  VerifierPort,
  WorkflowClassifierPort,
} from "./pipeline-ports.js";
import { calculatePipelineEvidenceCoverageV2 } from "./evidence-coverage-v2/index.js";

export type ContextPipelineAssessment = PipelineAssessment;

export interface OriginalSourceAnalysisPort {
  analyze(input: OriginalAnalysisInput, cancellation: CancellationToken): Promise<OriginalAnalysis>;
}

export interface ContextPipelinePublisher {
  publish(assessment: PipelineAssessment, cancellation: CancellationToken): Promise<void>;
}

export interface ContextPipelineDependencies {
  readonly classifier: WorkflowClassifierPort;
  readonly optimizer: OptimizerPort;
  readonly protector: ProtectorPort;
  readonly verifier: VerifierPort;
  readonly score: LegacyScorePort;
  readonly analyzer?: OriginalSourceAnalysisPort;
  readonly publisher?: ContextPipelinePublisher;
}

export interface ContextPipelineInput {
  readonly classificationInput: ClassificationInput;
  readonly currentReview?: VerificationInput["currentReview"];
  readonly currentPolicy: PipelinePolicyIdentity;
  readonly projection?: ProjectionBinding;
  readonly projectionFactory?: ContextPipelineProjectionFactory;
  readonly baseReviewBinding?: AssessmentBody["baseReviewBinding"];
  readonly exactSourceBlocks?: readonly string[];
  readonly authorizedSourceComparisons?: readonly AuthorizedSourceComparison[];
  readonly evidenceCoverageIdentity?: EvidenceCoverageV2Identity;
}

export interface ContextPipelineProjectionContext {
  readonly classification: ReturnType<typeof adaptBinaryWorkflowClassification>;
  readonly envelope: PipelineClassificationEnvelope;
  readonly originalAnalysis: OriginalAnalysis;
  readonly optimization: OptimizationResult;
  readonly contextAssessment: ContextAssessment;
  readonly protection: ProtectionResult;
  readonly verification: VerificationResult;
  readonly evidenceCoverageV2: EvidenceCoverageV2Projection;
  readonly legacyScore: SufficiencyReport;
}

export type ContextPipelineProjectionFactory = (
  context: ContextPipelineProjectionContext,
) => ProjectionBinding;

const defaultAnalyzer: OriginalSourceAnalysisPort = {
  async analyze(input) {
    return analyzeOriginalSources(input);
  },
};

function defaultCancellation(): CancellationToken {
  return { signal: new AbortController().signal };
}

function throwIfCancelled(cancellation: CancellationToken): void {
  cancellation.signal.throwIfAborted();
}

function assertSamePayload(expected: unknown, actual: unknown, stage: string): void {
  if (!isDeepStrictEqual(expected, actual)) {
    throw new TypeError(`${stage} stage returned a result that does not preserve its input payload.`);
  }
}

function validateInput(input: ContextPipelineInput): ContextPipelineInput {
  const classificationInput = ClassificationInputSchema.parse(input.classificationInput);
  const currentPolicy = PipelinePolicyIdentitySchema.parse(input.currentPolicy);
  const projection = input.projection === undefined ? undefined : ProjectionBindingSchema.parse(input.projection);
  if (projection === undefined && input.projectionFactory === undefined) {
    throw new TypeError("A pipeline projection or projection factory is required.");
  }
  if (input.currentReview !== undefined) {
    AssessmentBodySchema.shape.baseReviewBinding.parse(input.currentReview);
  }
  if (input.baseReviewBinding !== undefined) {
    AssessmentBodySchema.shape.baseReviewBinding.parse(input.baseReviewBinding);
  }
  const exactSourceBlocks = input.exactSourceBlocks?.map((block) => TextSchema.parse(block));
  const authorizedSourceComparisons = input.authorizedSourceComparisons?.map((comparison) =>
    AuthorizedSourceComparisonSchema.parse(comparison));
  const evidenceCoverageIdentity = input.evidenceCoverageIdentity === undefined
    ? undefined : EvidenceCoverageV2IdentitySchema.parse(input.evidenceCoverageIdentity);
  return {
    ...input,
    classificationInput,
    currentPolicy,
    ...(projection === undefined ? {} : { projection }),
    ...(exactSourceBlocks === undefined ? {} : { exactSourceBlocks }),
    ...(authorizedSourceComparisons === undefined ? {} : { authorizedSourceComparisons }),
    ...(evidenceCoverageIdentity === undefined ? {} : { evidenceCoverageIdentity }),
  };
}

function optimizationInput(
  input: ContextPipelineInput,
  classification: ReturnType<typeof adaptBinaryWorkflowClassification>,
  envelope: PipelineClassificationEnvelope,
  originalAnalysis: OriginalAnalysis,
): OptimizationInput {
  return {
    classification,
    evidenceContract: classification.status === "classified" ? classification.evidenceContract : null,
    intake: input.classificationInput.intake,
    originalAnalysis,
    classificationEnvelope: envelope,
  };
}

function legacyScoreInput(
  input: ContextPipelineInput,
  optimization: OptimizationResult,
): LegacyScoreInput {
  return {
    intake: input.classificationInput.intake,
    preparedContext: optimization.noise.preparedContext,
    optimization,
  };
}

export async function runContextPipeline(
  rawInput: ContextPipelineInput,
  dependencies: ContextPipelineDependencies,
  cancellation: CancellationToken = defaultCancellation(),
): Promise<ContextPipelineAssessment> {
  const input = validateInput(rawInput);
  throwIfCancelled(cancellation);

  const classified = await dependencies.classifier.classify(input.classificationInput, cancellation);
  throwIfCancelled(cancellation);
  const binary = BinaryWorkflowClassificationSchema.parse(classified);
  const envelope = PipelineClassificationEnvelopeSchema.parse(createPipelineClassificationEnvelope(binary));
  const legacyClassification = adaptBinaryWorkflowClassification(binary);
  throwIfCancelled(cancellation);

  const analyzed = await (dependencies.analyzer ?? defaultAnalyzer).analyze({
    intake: input.classificationInput.intake,
    classification: envelope,
    ...(input.exactSourceBlocks === undefined ? {} : { exactSourceBlocks: input.exactSourceBlocks }),
    ...(input.authorizedSourceComparisons === undefined
      ? {}
      : { authorizedSourceComparisons: input.authorizedSourceComparisons }),
  }, cancellation);
  throwIfCancelled(cancellation);
  const analysis = OriginalAnalysisSchema.parse(analyzed);

  const optimized = await dependencies.optimizer.optimize(
    optimizationInput(input, legacyClassification, envelope, analysis),
    cancellation,
  );
  throwIfCancelled(cancellation);
  const optimization = OptimizationResultSchema.parse(optimized);
  if (optimization.classificationEnvelope === undefined
    || !isDeepStrictEqual(optimization.classificationEnvelope, envelope)) {
    throw new TypeError("Optimize stage did not return the active classification envelope.");
  }
  if (!isDeepStrictEqual(optimization.classification, legacyClassification)
    || !isDeepStrictEqual(optimization.originalAnalysis, analysis)) {
    throw new TypeError("Optimize stage returned classification or original analysis from a different pipeline.");
  }
  const contextAssessment = createContextAssessment(optimization);
  throwIfCancelled(cancellation);

  const currentReview = input.currentReview ?? input.baseReviewBinding ?? {
    generation: randomUUID(),
    revision: 1,
    preparation: optimization.noise.canonicalPreparationBinding,
  };
  const baseReviewBinding = input.baseReviewBinding ?? currentReview;
  AssessmentBodySchema.shape.baseReviewBinding.parse(currentReview);
  AssessmentBodySchema.shape.baseReviewBinding.parse(baseReviewBinding);

  const protectedResult = await dependencies.protector.protect({ optimization }, cancellation);
  throwIfCancelled(cancellation);
  const protection = ProtectionResultSchema.parse(protectedResult);
  assertSamePayload(optimization, protection.input, "Protect");
  throwIfCancelled(cancellation);

  const verificationInput: VerificationInput = {
    capturedIntake: input.classificationInput.intake,
    originalAnalysis: analysis,
    optimization,
    protection,
    currentReview,
    currentPolicy: input.currentPolicy,
  };
  const verified = await dependencies.verifier.verify(verificationInput, cancellation);
  throwIfCancelled(cancellation);
  const verification = VerificationResultSchema.parse(verified);
  assertSamePayload(protection, verification.input, "Verify");
  throwIfCancelled(cancellation);

  const evidenceCoverageV2 = await calculatePipelineEvidenceCoverageV2({
    intake: input.classificationInput.intake,
    envelope,
    optimization,
    verification,
    ...(input.evidenceCoverageIdentity === undefined
      ? {} : { identity: input.evidenceCoverageIdentity }),
    signal: cancellation.signal,
  });
  throwIfCancelled(cancellation);

  const scored = await dependencies.score.score(
    legacyScoreInput(input, optimization),
    cancellation,
  );
  throwIfCancelled(cancellation);
  const score = SufficiencyReportSchema.parse(scored);
  const projection = input.projectionFactory === undefined
    ? input.projection
    : ProjectionBindingSchema.parse(input.projectionFactory({
        classification: legacyClassification,
        envelope,
        originalAnalysis: analysis,
        optimization,
        contextAssessment,
        protection,
        verification,
        evidenceCoverageV2,
        legacyScore: score,
      }));
  if (projection === undefined) {
    throw new TypeError("The pipeline did not produce a projection.");
  }

  const assessment = sealPipelineAssessment({
    schemaVersion: 1,
    policy: input.currentPolicy,
    task: analysis.task,
    sources: analysis.sources,
    preparation: optimization.noise.canonicalPreparationBinding,
    classification: legacyClassification,
    classificationEnvelope: envelope,
    originalAnalysis: analysis,
    optimization,
    contextAssessment,
    protection,
    verification,
    evidenceCoverageV2,
    legacyScore: score,
    scoreSource: evidenceCoverageV2.status === "available"
      ? "evidence-coverage-v2" : "legacy-sufficiency-v1",
    projection,
    baseReviewBinding,
  });
  throwIfCancelled(cancellation);

  if (dependencies.publisher !== undefined) {
    await dependencies.publisher.publish(assessment, cancellation);
    throwIfCancelled(cancellation);
  }
  return assessment;
}
