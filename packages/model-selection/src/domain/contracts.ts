import { z } from "zod";
import { DeveloperSignalMatrixSchema, HashSchema, TextSchema, TokenCountSchema } from "@context-overflow/core";

/** Completion means all seven checks reported, not that every check passed. */
export const CompletedContextSignalsSchema = DeveloperSignalMatrixSchema.refine(
  ({ signals }) => signals.every((signal, index) => signal.id === `CQ-0${index + 1}`),
  "Model selection requires CQ-01 through CQ-07 exactly once in canonical order.",
);

export const ModelSelectionBindingSchema = z.strictObject({
  promptDigest: HashSchema,
  reviewGeneration: z.uuid(),
  reviewRevision: z.number().int().positive(),
});

export const ModelSelectionRequestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  promptOrigin: z.enum(["suggested", "edited", "configured-handoff"]),
  prompt: TextSchema.min(1).max(8 * 1024 * 1024),
  binding: ModelSelectionBindingSchema,
  completedSignals: CompletedContextSignalsSchema,
  // Informational only: model advice is based solely on the resultant prompt
  // and never overrides or is overridden by this evidence-gate state.
  gate: z.strictObject({
    decision: z.enum(["proceed", "gather-more-evidence"]),
    readiness: z.enum(["unvalidated", "ready", "needs-evidence", "blocked"]),
  }),
  inputTokens: TokenCountSchema,
});

const ModelId = z.string().trim().min(1).max(256);
const ProposalFields = {
  action: z.enum(["keep-current", "recommend-model", "gather-evidence"]),
  currentModelId: ModelId.nullable(),
  recommendedModelId: ModelId.nullable(),
  eligibleModelIds: z.array(ModelId).max(256),
  reasons: z.array(z.string().min(1).max(512)).min(1).max(8),
};

function validRecommendation(value: {
  action: string;
  currentModelId: string | null;
  recommendedModelId: string | null;
  eligibleModelIds: string[];
}): boolean {
  if (new Set(value.eligibleModelIds).size !== value.eligibleModelIds.length) return false;
  return value.action === "recommend-model"
    ? value.currentModelId !== null && value.recommendedModelId !== null
      && value.currentModelId !== value.recommendedModelId
      && value.eligibleModelIds.includes(value.recommendedModelId)
    : value.recommendedModelId === null;
}

/** The selector port owns host/policy eligibility; it cannot rewrite the payload. */
export const ModelAdviceProposalSchema = z.strictObject(ProposalFields).refine(
  validRecommendation,
  "A replacement requires a known current model and a distinct eligible recommendation.",
);

/** Separate from the legacy CQ matrix and model-fit-facts-v1 contract. */
export const ModelSelectionResultSchema = z.strictObject({
  schemaVersion: z.literal(1),
  method: z.literal("post-context-model-selection-v1"),
  promptOrigin: z.enum(["suggested", "edited", "configured-handoff"]),
  binding: ModelSelectionBindingSchema,
  status: z.enum(["ready", "unavailable"]),
  ...ProposalFields,
  inputTokens: TokenCountSchema,
  automaticRouting: z.literal(false),
}).refine(validRecommendation, "Model advice contains an invalid recommendation.")
  .refine((value) => value.status !== "unavailable"
    || (value.recommendedModelId === null && value.currentModelId === null && value.eligibleModelIds.length === 0),
  "Unavailable advice cannot assert model metadata.");

export type ModelSelectionRequest = z.infer<typeof ModelSelectionRequestSchema>;
export type ModelAdviceProposal = z.infer<typeof ModelAdviceProposalSchema>;
export type ModelSelectionResult = z.infer<typeof ModelSelectionResultSchema>;