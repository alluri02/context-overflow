import type { OptimizationInput, OptimizationResult } from "@context-overflow/core";

/**
 * F1 deliberately exposes only the worker seam. No production optimizer is
 * registered until the Noise/Gap/Conflict implementation packet lands.
 */
export interface OptimizationWorker {
  optimize(input: OptimizationInput): Promise<OptimizationResult>;
}
