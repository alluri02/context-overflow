import type { PipelineAssessment } from "@context-overflow/core";

/**
 * Composition is intentionally absent in F1. This type marks the future
 * application boundary without registering an unfinished production path.
 */
export type ContextPipelineAssessment = PipelineAssessment;
