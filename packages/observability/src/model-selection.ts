import { z } from "zod";
import { ModelSelectionResultSchema } from "@context-overflow/model-selection";
import type { ModelSelectionResult } from "@context-overflow/model-selection";

const ModelReasonSchema = z.string().min(1).max(256).refine((value) => value.isWellFormed(), {
  message: "Model-selection reason must contain valid Unicode scalar values.",
});

export const AuditModelSelectionSchema = z.strictObject({
  schemaVersion: ModelSelectionResultSchema.shape.schemaVersion,
  method: ModelSelectionResultSchema.shape.method,
  promptOrigin: ModelSelectionResultSchema.shape.promptOrigin,
  binding: ModelSelectionResultSchema.shape.binding,
  status: ModelSelectionResultSchema.shape.status,
  action: ModelSelectionResultSchema.shape.action,
  currentModelId: ModelSelectionResultSchema.shape.currentModelId,
  recommendedModelId: ModelSelectionResultSchema.shape.recommendedModelId,
  eligibleModelIds: z.array(z.string().min(1).max(256)).max(32),
  eligibleModelCount: z.number().int().nonnegative().max(256),
  eligibleModelsTruncated: z.boolean(),
  reasons: z.array(ModelReasonSchema).max(4),
  detailsTruncated: z.boolean(),
  inputTokens: ModelSelectionResultSchema.shape.inputTokens,
  automaticRouting: ModelSelectionResultSchema.shape.automaticRouting,
});
export type AuditModelSelection = z.infer<typeof AuditModelSelectionSchema>;

function bounded(value: string): { value: string; truncated: boolean } {
  let result = "";
  for (const character of value) {
    if (result.length + character.length > 256) return { value: result, truncated: true };
    result += character;
  }
  return { value: result, truncated: false };
}

export function projectModelSelectionResult(result: ModelSelectionResult): AuditModelSelection {
  const parsed = ModelSelectionResultSchema.parse(result);
  const eligibleModelIds = parsed.eligibleModelIds.slice(0, 32);
  const reasons = parsed.reasons.slice(0, 4).map(bounded);
  return AuditModelSelectionSchema.parse({
    schemaVersion: parsed.schemaVersion,
    method: parsed.method,
    promptOrigin: parsed.promptOrigin,
    binding: parsed.binding,
    status: parsed.status,
    action: parsed.action,
    currentModelId: parsed.currentModelId,
    recommendedModelId: parsed.recommendedModelId,
    eligibleModelIds,
    eligibleModelCount: parsed.eligibleModelIds.length,
    eligibleModelsTruncated: eligibleModelIds.length !== parsed.eligibleModelIds.length,
    reasons: reasons.map((reason) => reason.value),
    detailsTruncated: reasons.length !== parsed.reasons.length || reasons.some((reason) => reason.truncated),
    inputTokens: parsed.inputTokens,
    automaticRouting: parsed.automaticRouting,
  });
}
