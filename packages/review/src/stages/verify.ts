import {
  IntakeOutputSchema,
  OptimizationResultSchema,
  OriginalAnalysisSchema,
  PipelinePolicyIdentitySchema,
  ProtectionResultSchema,
  type VerificationInput,
  type VerificationResult,
} from "@context-overflow/core";
import { z } from "zod";
import type { CancellationToken } from "../pipeline-ports.js";

export type VerifyStageResult = VerificationResult;

const CurrentReviewSchema = z.strictObject({
  generation: z.uuid(),
  revision: z.number().int().positive(),
  preparation: z.strictObject({
    caseHandle: z.string().regex(/^blob:sha256:[0-9a-f]{64}$/),
    preparedTextHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  }),
});

const VerificationInputSchema = z.strictObject({
  capturedIntake: IntakeOutputSchema,
  originalAnalysis: OriginalAnalysisSchema,
  optimization: OptimizationResultSchema,
  protection: ProtectionResultSchema,
  currentReview: CurrentReviewSchema,
  currentPolicy: PipelinePolicyIdentitySchema,
});

export async function passThroughVerify(
  input: VerificationInput,
  cancellation: CancellationToken,
): Promise<VerifyStageResult> {
  cancellation.signal.throwIfAborted();
  VerificationInputSchema.parse(input);
  cancellation.signal.throwIfAborted();

  const result = {
    implementation: "passthrough-v1" as const,
    status: "not-implemented" as const,
    decision: "not-evaluated" as const,
    verificationScore: null,
    input: input.protection,
  };
  return result;
}
