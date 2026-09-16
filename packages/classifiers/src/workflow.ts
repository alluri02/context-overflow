import type { ClassificationInput, WorkflowClassification } from "@context-overflow/core";

/**
 * F1 freezes the pure classifier seam. The deterministic implementation lands
 * in the classifier worker packet and is not registered here yet.
 */
export type WorkflowClassifier = (input: ClassificationInput) => WorkflowClassification;
