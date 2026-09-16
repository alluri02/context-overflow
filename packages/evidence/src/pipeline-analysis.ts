import type { OriginalAnalysis } from "@context-overflow/core";

/**
 * The production source-analysis adapter is owned by the signals worker.
 * F1 only freezes its output seam.
 */
export type PipelineAnalysis = OriginalAnalysis;
