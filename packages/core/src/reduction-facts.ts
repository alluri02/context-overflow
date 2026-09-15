import { z } from "zod";
import type { TransformationRecord } from "./contracts.js";
import type { TokenChange } from "./tokenizer.js";

export const ReductionFactsSchema = z.strictObject({
  method: z.literal("cq05-reduction-facts-v1"),
  originalBytes: z.number().int().nonnegative(),
  preparedBytes: z.number().int().nonnegative(),
  savedBytes: z.number().int(),
  profitable: z.boolean(),
  transformationCount: z.number().int().nonnegative(),
  budgetBytes: z.number().int().positive().nullable(),
  withinBudget: z.boolean().nullable(),
  scopeKind: z.enum(["whole-intake", "explicit-source-range"]),
  budgetPolicy: z.enum(["not-specified", "satisfied", "split-required"]),
  mandatoryEvidencePreserved: z.boolean(),
  action: z.enum(["keep-original", "prepare-selected", "request-split"]),
});

export type ReductionFacts = z.infer<typeof ReductionFactsSchema>;

export function deriveReductionFacts(
  original: string | number,
  preparedText: string,
  tokenChange: TokenChange,
  transformations: readonly TransformationRecord[],
  budgetBytes: number | null = null,
  policy: { scopeKind?: "whole-intake" | "explicit-source-range"; mandatoryEvidencePreserved?: boolean } = {},
): ReductionFacts {
  const originalBytes = typeof original === "number" ? original : Buffer.byteLength(original, "utf8");
  const preparedBytes = Buffer.byteLength(preparedText, "utf8");
  const profitable = preparedBytes < originalBytes && tokenChange.delta < 0;
  const withinBudget = budgetBytes === null ? null : preparedBytes <= budgetBytes;
  const action = withinBudget === false ? "request-split" : profitable ? "prepare-selected" : "keep-original";
  const budgetPolicy = withinBudget === null ? "not-specified" : withinBudget ? "satisfied" : "split-required";
  return ReductionFactsSchema.parse({
    method: "cq05-reduction-facts-v1", originalBytes, preparedBytes,
    savedBytes: originalBytes - preparedBytes, profitable,
    transformationCount: transformations.length, budgetBytes, withinBudget,
    scopeKind: policy.scopeKind ?? "whole-intake", budgetPolicy,
    mandatoryEvidencePreserved: policy.mandatoryEvidencePreserved ?? true, action,
  });
}