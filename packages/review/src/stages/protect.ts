import {
  OptimizationResultSchema,
  type ProtectionInput,
  type ProtectionResult,
} from "@context-overflow/core";
import type { CancellationToken } from "../pipeline-ports.js";

export type ProtectStageResult = ProtectionResult;

export async function passThroughProtect(
  input: ProtectionInput,
  cancellation: CancellationToken,
): Promise<ProtectStageResult> {
  cancellation.signal.throwIfAborted();
  OptimizationResultSchema.parse(input.optimization);
  cancellation.signal.throwIfAborted();

  return {
    implementation: "passthrough-v1",
    status: "not-implemented",
    input: input.optimization,
  };
}
