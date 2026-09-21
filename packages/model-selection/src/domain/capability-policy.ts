import { z } from "zod";
import { classifyTaskFit } from "./task-fit.js";

const IdentifierSchema = z.string().min(1).max(256).regex(/^\S+$/);
const ReasonSchema = z.string().min(1).max(512);
const CategorySchema = z.enum(["tool-suitable", "fast", "deeper-reasoning", "large-context"]);
const TokenLimitSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const EntrySchema = z.strictObject({
  modelId: IdentifierSchema,
  categories: z.array(CategorySchema).min(1).max(4)
    .refine((values) => new Set(values).size === values.length, "Categories must be unique."),
  metadataConfidence: z.enum(["reliable", "unknown"]),
  preferenceRank: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  contextWindowTokens: TokenLimitSchema.optional(),
  maxOutputTokens: TokenLimitSchema.optional(),
  supportedTools: z.array(IdentifierSchema).max(256).optional(),
  allowedAccessPolicies: z.array(IdentifierSchema).max(256).optional(),
  // Editorial estimated AI inference cost (USD per 1,000,000 tokens), not a
  // vendor-guaranteed or measured rate. Absent means unknown, not free.
  costPerMillionTokens: z.number().positive().finite().optional(),
  note: ReasonSchema.optional(),
});

/** Versioned editorial capability data, independent of the host roster. */
export const CapabilityPolicySchema = z.strictObject({
  version: z.string().min(1).max(128).regex(/^\S+$/),
  entries: z.array(EntrySchema).max(256),
}).refine(({ entries }) => new Set(entries.map(({ modelId }) => modelId)).size === entries.length,
  "Duplicate curated model IDs are not allowed.");

export type CapabilityPolicy = z.infer<typeof CapabilityPolicySchema>;
type Category = z.infer<typeof CategorySchema>;

const FactSchema = z.strictObject({
  id: z.enum(["MF-01", "MF-02", "MF-03", "MF-04"]),
  detected: z.boolean(),
  reason: ReasonSchema,
});

// Keep explanations bounded and prompt-free at the pure domain boundary.
const SelectionSchema = z.strictObject({
  action: z.enum(["keep-current", "recommend-model"]),
  recommendedModelId: IdentifierSchema.nullable(),
  eligibleModelIds: z.array(IdentifierSchema).max(256),
  reasons: z.array(ReasonSchema).min(1).max(8),
  facts: z.array(FactSchema).length(4),
  currentContextWindowTokens: TokenLimitSchema.nullable(),
  currentModelCostPerMillionTokens: z.number().positive().finite().nullable(),
  recommendedModelCostPerMillionTokens: z.number().positive().finite().nullable(),
});

export type TaskModelSelection = z.infer<typeof SelectionSchema>;
export interface TaskModelSelectionInput {
  prompt: string;
  estimatedTokens: number;
  currentModelId: string;
  availableModelIds: readonly string[];
  policy: CapabilityPolicy;
  requiredTools?: readonly string[];
  accessPolicy?: string;
}

const SAFETY_MARGIN = 0.7;
const REPLACEMENT_HEADROOM = 1.3;
const CONTEXT_SAFETY_PRIORITY = 10;

/**
 * Port of source model-capability-policy eligibility and policy-engine's
 * recommendation merge. No IO, name-based capability inference, CQ gate,
 * SDK calls, token estimation, or model switching belongs in this layer.
 * The caller supplies an input-token estimate, not an output token budget.
 */
export function selectTaskModel(input: TaskModelSelectionInput): TaskModelSelection {
  const policy = CapabilityPolicySchema.parse(input.policy);
  const estimatedTokens = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).parse(input.estimatedTokens);
  const currentModelId = IdentifierSchema.parse(input.currentModelId);
  const byId = new Map(policy.entries.map((entry) => [entry.modelId, entry]));
  const current = byId.get(currentModelId);
  const unresolvedAuto = currentModelId === "auto";
  // Unreliable metadata cannot establish either pressure or clearance.
  const currentContextWindowTokens = !unresolvedAuto && current?.metadataConfidence === "reliable"
    ? current.contextWindowTokens ?? null : null;
  const pressure = currentContextWindowTokens !== null
    && estimatedTokens >= currentContextWindowTokens * SAFETY_MARGIN;
  const minimumContextTokens = Math.ceil(estimatedTokens * REPLACEMENT_HEADROOM);
  const currentModelCostPerMillionTokens = !unresolvedAuto && current?.metadataConfidence === "reliable"
    ? current.costPerMillionTokens ?? null : null;
  function costOf(modelId: string | null): number | null {
    if (modelId === null) return null;
    const entry = byId.get(modelId);
    return entry?.metadataConfidence === "reliable" ? entry.costPerMillionTokens ?? null : null;
  }
  const fit = classifyTaskFit(input.prompt);
  const facts: TaskModelSelection["facts"] = [
    {
      id: "MF-01", detected: fit.exactOperation,
      reason: fit.exactOperation
        ? "An instruction sentence pairs a mechanical operation with a known structured target, with no semantic marker anywhere in the request."
        : "No instruction-only operation and target pair in the same sentence, or a whole-request semantic marker vetoes exact-operation advice.",
    },
    {
      id: "MF-02", detected: fit.boundedRoutine,
      reason: fit.boundedRoutine
        ? "A named routine task, or explicit output and bounded scope with supplied evidence, qualifies without a whole-request risk or unresolved-dependency marker."
        : "No named routine task or evidence-grounded output and scope qualifies, or a whole-request risk or unresolved dependency vetoes routine advice.",
    },
    {
      id: "MF-03", detected: fit.reasoningIntensive,
      reason: `Whole-request complexity confidence is ${fit.reasoningConfidence.toFixed(1)} across four independent categories; deeper reasoning requires at least 2.0. Human review is not replaced by model advice.`,
    },
    {
      id: "MF-04", detected: pressure,
      reason: currentContextWindowTokens === null
        ? "Current context-window capacity is unknown or unreliable; pressure cannot be determined. Not detected does not establish context safety."
        : pressure
          ? `Estimated input is ${estimatedTokens} tokens, at or above 70% of the curated ${currentContextWindowTokens}-token window. A replacement needs at least ${minimumContextTokens} context tokens (30% headroom).`
          : `Estimated input is ${estimatedTokens} tokens, below 70% of the curated ${currentContextWindowTokens}-token window. This estimate is not a guarantee of fit including output and host overhead.`,
    },
  ];

  function result(action: TaskModelSelection["action"], recommendedModelId: string | null,
    eligibleModelIds: string[], reasons: string[]): TaskModelSelection {
    return SelectionSchema.parse({ action, recommendedModelId, eligibleModelIds, reasons, facts, currentContextWindowTokens,
      currentModelCostPerMillionTokens, recommendedModelCostPerMillionTokens: costOf(recommendedModelId) });
  }

  if (unresolvedAuto) {
    return result("keep-current", null, [], [
      "The current model is auto; its resolved concrete identity is unknown, so no concrete replacement can be recommended.",
      facts[3]!.reason,
    ]);
  }

  // Source order: curator rank (lower first), then stable host order. A
  // missing rank sorts last. Do not mutate the host roster or policy arrays.
  const available = [...new Set(input.availableModelIds)];
  function eligible(category: Category, minimum?: number): string[] {
    return available.map((modelId, hostOrder) => ({ entry: byId.get(modelId), hostOrder }))
      .filter(({ entry }) => entry !== undefined
        && entry.modelId !== "auto"
        && entry.metadataConfidence === "reliable"
        && entry.categories.includes(category)
        && (input.requiredTools === undefined || input.requiredTools.every((tool) => entry.supportedTools?.includes(tool)))
        && (input.accessPolicy === undefined || entry.allowedAccessPolicies?.includes(input.accessPolicy) === true)
        && (minimum === undefined || (entry.contextWindowTokens !== undefined && entry.contextWindowTokens >= minimum)))
      .sort((left, right) => {
        const leftRank = left.entry?.preferenceRank ?? Number.MAX_SAFE_INTEGER;
        const rightRank = right.entry?.preferenceRank ?? Number.MAX_SAFE_INTEGER;
        return leftRank === rightRank ? left.hostOrder - right.hostOrder : leftRank - rightRank;
      })
      .map(({ entry }) => entry!.modelId);
  }

  const checks: { fact: TaskModelSelection["facts"][number]; category: Category; priority: number }[] = [
    { fact: facts[0]!, category: "tool-suitable", priority: 0 },
    { fact: facts[1]!, category: "fast", priority: 0 },
    { fact: facts[2]!, category: "deeper-reasoning", priority: 0 },
    { fact: facts[3]!, category: "large-context", priority: CONTEXT_SAFETY_PRIORITY },
  ];
  const recommendations: { recommendedModelId: string; eligibleModelIds: string[]; priority: number;
    fact: TaskModelSelection["facts"][number] }[] = [];
  const notes: string[] = [];
  for (const { fact, category, priority } of checks) {
    if (!fact.detected) continue;
    const eligibleModelIds = eligible(category, category === "large-context" ? minimumContextTokens : undefined);
    const recommendedModelId = eligibleModelIds.find((id) => id !== currentModelId);
    if (recommendedModelId === undefined) {
      notes.push(eligibleModelIds.length === 0
        ? `${fact.id}: No available, reliably curated ${category} model satisfies the active requirements; this check has no replacement candidate.`
        : `${fact.id}: The current model is the only eligible ${category} model; this check does not recommend it as its own replacement.`);
    } else {
      recommendations.push({ recommendedModelId, eligibleModelIds, priority, fact });
    }
  }

  // As in the source, precedence applies to actual recommendations, not
  // merely detected facts. A pressure finding without a candidate remains a
  // warning even if another check can offer task-fit (not capacity) advice.
  const highestPriority = Math.max(0, ...recommendations.map(({ priority }) => priority));
  const winning = recommendations.filter(({ priority }) => priority === highestPriority);
  const candidateIds = [...new Set(winning.map(({ recommendedModelId }) => recommendedModelId))];
  const eligibleModelIds = [...new Set(winning.flatMap((candidate) => candidate.eligibleModelIds))];
  const capacityNotes = currentContextWindowTokens === null ? [facts[3]!.reason]
    : pressure && highestPriority < CONTEXT_SAFETY_PRIORITY
      ? ["Context pressure remains unresolved: no eligible large-context replacement was found. Task-fit advice is not context clearance."] : [];

  if (candidateIds.length > 1) {
    return result("keep-current", null, eligibleModelIds, [
      "Two checks suggested different models at the same priority, so the current model is kept rather than choosing arbitrarily.",
      ...capacityNotes,
    ]);
  }
  const recommendedModelId = candidateIds[0];
  if (recommendedModelId !== undefined) {
    const reason = winning[0]!.fact.id === "MF-01"
      ? "This is a focused transformation with a clear output, so the suggested model should handle it efficiently."
      : winning[0]!.fact.id === "MF-02"
        ? "This is a focused, routine task with clear scope, so the suggested model should handle it efficiently."
        : winning[0]!.fact.id === "MF-03"
          ? "This task involves several reasoning factors, so the suggested model is a better fit."
          : `This prompt is about ${estimatedTokens} tokens and needs a model with more context capacity.`;
    return result("recommend-model", recommendedModelId, eligibleModelIds, [reason]);
  }
  return result("keep-current", null, [], [
    ...(notes.length > 0 ? notes : ["No check found a reason to suggest a different model."]),
    ...capacityNotes,
  ]);
}