import { z } from "zod";
import { HashSchema } from "@context-overflow/core";
import { ModelSelectionResultSchema } from "./contracts.js";

export const ModelCatalogEntrySchema = z.strictObject({
  id: z.string().min(1).max(256).regex(/^\S+$/),
  name: z.string().min(1).max(512),
  enabled: z.boolean(),
});
export const HostModelSnapshotSchema = z.strictObject({
  sessionId: z.string().min(1).max(512),
  currentModelId: z.string().min(1).max(256).nullable(),
  // Complete host roster, never the policy's recommendation subset.
  models: z.array(ModelCatalogEntrySchema).max(10_000),
  catalogStatus: z.enum(["available", "unavailable"]),
  fingerprint: HashSchema,
}).refine((value) => new Set(value.models.map(({ id }) => id)).size === value.models.length,
  "Host catalog IDs must be unique.");

export const ModelReviewViewSchema = z.strictObject({
  schemaVersion: z.literal(1),
  adviceId: z.uuid(),
  result: ModelSelectionResultSchema,
  availableModels: z.array(ModelCatalogEntrySchema).max(10_000),
  catalogStatus: z.enum(["available", "unavailable"]),
  observedCurrentModelId: z.string().min(1).max(256).nullable(),
  policyVersion: z.string().min(1).max(128),
  currentContextWindowTokens: z.number().int().positive().nullable(),
  // Editorial estimate (USD/1M tokens), not a vendor-quoted or billed rate.
  currentModelCostPerMillionTokens: z.number().positive().finite().nullable(),
  recommendedModelCostPerMillionTokens: z.number().positive().finite().nullable(),
  facts: z.array(z.strictObject({
    id: z.enum(["MF-01", "MF-02", "MF-03", "MF-04"]),
    detected: z.boolean(), reason: z.string().min(1).max(512),
  })).max(4),
  decision: z.enum(["pending", "accepted", "rejected", "unconfirmed", "unavailable"]),
  canAccept: z.boolean(),
  message: z.string().max(1024),
});
export type HostModelSnapshot = z.infer<typeof HostModelSnapshotSchema>;
export type ModelReviewView = z.infer<typeof ModelReviewViewSchema>;