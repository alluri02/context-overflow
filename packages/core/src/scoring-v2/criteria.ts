import { z } from "zod";
import { EvidenceIdSchema } from "../contracts.js";
import { DescriptionSchema, IdentifierSchema } from "../source.js";
import {
  CriterionApplicabilitySchema,
  CriterionAssessmentSchema,
  CriterionIdSchema,
  CriterionValuePermilleSchema,
  ScoringProfileSchema,
  ScoringV2Error,
  hashScoringSpec,
} from "./contracts.js";
import type { CriterionAssessment, CriterionId, CriterionValuePermille } from "./contracts.js";

export const ChecklistItemSchema = z.strictObject({
  id: IdentifierSchema,
  description: DescriptionSchema,
  applicability: CriterionApplicabilitySchema,
});
export type ChecklistItem = z.infer<typeof ChecklistItemSchema>;

export const CriterionLevelSchema = z.strictObject({
  valuePermille: CriterionValuePermilleSchema.refine((value) => value > 0, "Zero is the implicit baseline."),
  requires: z.array(IdentifierSchema),
});
export type CriterionLevel = z.infer<typeof CriterionLevelSchema>;

export const CriterionRubricSchema = z.strictObject({
  version: DescriptionSchema,
  profile: ScoringProfileSchema,
  criterion: CriterionIdSchema,
  applicability: CriterionApplicabilitySchema,
  items: z.array(ChecklistItemSchema),
  levels: z.array(CriterionLevelSchema).length(4),
}).superRefine((rubric, context) => {
  const itemIds = rubric.items.map((item) => item.id);
  if (new Set(itemIds).size !== itemIds.length) {
    context.addIssue({ code: "custom", path: ["items"], message: "Checklist item IDs must be unique." });
  }
  const expectedLevels: CriterionValuePermille[] = [250, 500, 750, 1000];
  if (rubric.levels.some((level, index) => level.valuePermille !== expectedLevels[index])) {
    context.addIssue({ code: "custom", path: ["levels"], message: "Levels must be exactly 250, 500, 750, and 1000 permille." });
  }
  let prior = new Set<string>();
  rubric.levels.forEach((level, index) => {
    const required = new Set(level.requires);
    if (required.size !== level.requires.length || level.requires.some((id) => !itemIds.includes(id))) {
      context.addIssue({ code: "custom", path: ["levels", index, "requires"], message: "Level requirements must be unique known checklist IDs." });
    }
    if ([...prior].some((id) => !required.has(id))
      || (rubric.applicability !== "not-applicable" && required.size <= prior.size)) {
      context.addIssue({ code: "custom", path: ["levels", index, "requires"], message: "Each higher level must be a strict superset of the lower level." });
    }
    prior = required;
  });
  const applicable = rubric.items.filter((item) => item.applicability !== "not-applicable");
  if (rubric.applicability !== "not-applicable" && applicable.length === 0) {
    context.addIssue({ code: "custom", path: ["items"], message: "Applicable criteria require at least one applicable checklist item." });
  }
  if (rubric.applicability !== "not-applicable" && (rubric.levels[0]?.requires.length ?? 0) === 0) {
    context.addIssue({ code: "custom", path: ["levels", 0, "requires"], message: "The first scored level cannot be empty." });
  }
  if (rubric.applicability === "required" && !rubric.items.some((item) => item.applicability === "required")) {
    context.addIssue({ code: "custom", path: ["items"], message: "A required criterion needs at least one required checklist item." });
  }
  if (rubric.applicability === "not-applicable"
    && (rubric.items.some((item) => item.applicability !== "not-applicable")
      || rubric.levels.some((level) => level.requires.length > 0))) {
    context.addIssue({ code: "custom", path: ["items"], message: "A not-applicable criterion cannot contain applicable or scoring requirements." });
  }
});
export type CriterionRubric = z.infer<typeof CriterionRubricSchema>;

export const ChecklistObservationSchema = z.strictObject({
  itemId: IdentifierSchema,
  state: z.enum(["present", "missing", "unknown", "contradicted", "not-applicable"]),
  evidenceIds: z.array(EvidenceIdSchema),
  finding: DescriptionSchema,
});
export type ChecklistObservation = z.infer<typeof ChecklistObservationSchema>;

export function criterionRubricHash(rubric: CriterionRubric): string {
  return hashScoringSpec(CriterionRubricSchema.parse(rubric));
}

function achievedLevel(
  rubric: CriterionRubric,
  observations: ReadonlyMap<string, ChecklistObservation>,
  unknownAsPresent: boolean,
): CriterionValuePermille {
  let achieved: CriterionValuePermille = 0;
  for (const level of rubric.levels) {
    const complete = level.requires.every((id) => {
      const state = observations.get(id)?.state;
      return state === "present" || state === "not-applicable" || (unknownAsPresent && state === "unknown");
    });
    if (complete) {
      achieved = level.valuePermille;
    }
  }
  return achieved;
}

export function assessCriterion(
  inputRubric: CriterionRubric,
  inputObservations: readonly ChecklistObservation[],
): CriterionAssessment {
  const rubric = CriterionRubricSchema.parse(inputRubric);
  const observations = inputObservations.map((observation) => ChecklistObservationSchema.parse(observation));
  const itemIds = rubric.items.map((item) => item.id);
  const observedIds = observations.map((observation) => observation.itemId);
  if (observedIds.length !== itemIds.length
    || new Set(observedIds).size !== observedIds.length
    || itemIds.some((id) => !observedIds.includes(id))) {
    throw new ScoringV2Error(`Criterion ${rubric.criterion} requires exactly one observation for every declared checklist item.`);
  }
  const byId = new Map(observations.map((observation) => [observation.itemId, observation]));
  rubric.items.forEach((item) => {
    const observation = byId.get(item.id);
    if (observation?.state === "not-applicable" && item.applicability !== "not-applicable") {
      throw new ScoringV2Error(`Checklist item ${item.id} was not predeclared not applicable.`);
    }
    if (observation?.state !== "not-applicable" && item.applicability === "not-applicable") {
      throw new ScoringV2Error(`Checklist item ${item.id} must remain not applicable.`);
    }
  });

  if (rubric.applicability === "not-applicable") {
    return CriterionAssessmentSchema.parse({
      criterion: rubric.criterion,
      applicability: rubric.applicability,
      state: "not-applicable",
      zeroPermitted: true,
      valuePermille: 0,
      lowerPermille: 0,
      upperPermille: 0,
      assessedItems: 0,
      totalItems: 0,
      evidenceIds: [],
      finding: `Criterion ${rubric.criterion} is predeclared not applicable for ${rubric.profile}.`,
    });
  }

  const lowerPermille = achievedLevel(rubric, byId, false);
  const upperPermille = achievedLevel(rubric, byId, true);
  const contradicted = observations.some((observation) => observation.state === "contradicted");
  const unknown = observations.some((observation) => observation.state === "unknown");
  const missingRequired = rubric.items.some((item) =>
    item.applicability === "required" && byId.get(item.id)?.state === "missing");
  const state = contradicted ? "contradicted"
    : unknown ? "unknown"
      : missingRequired ? "missing-required"
        : "present";
  const exact = state === "unknown" ? null : contradicted || missingRequired ? 0 : lowerPermille;
  const zeroPermitted = state === "present" && rubric.applicability === "optional" && exact === 0;
  const evidenceIds = [...new Set(observations.flatMap((observation) => observation.evidenceIds))];
  const unresolved = observations
    .filter((observation) => observation.state !== "present" && observation.state !== "not-applicable")
    .map((observation) => observation.finding);
  return CriterionAssessmentSchema.parse({
    criterion: rubric.criterion,
    applicability: rubric.applicability,
    state,
    zeroPermitted,
    valuePermille: exact,
    lowerPermille: contradicted || missingRequired ? 0 : lowerPermille,
    upperPermille: contradicted || missingRequired ? 0 : upperPermille,
    assessedItems: observations.filter((observation) => observation.state !== "unknown"
      && observation.state !== "not-applicable").length,
    totalItems: rubric.items.filter((item) => item.applicability !== "not-applicable").length,
    evidenceIds,
    finding: unresolved.length === 0
      ? `Criterion ${rubric.criterion} satisfies the ${exact ?? lowerPermille} permille checklist level.`
      : unresolved.join(" "),
  });
}

export const FrozenSemanticAssessmentRequestSchema = z.strictObject({
  version: z.literal("frozen-semantic-assessor-v2"),
  modelHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  promptHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  inputHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  configHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  cacheKey: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  allowedEvidenceIds: z.array(EvidenceIdSchema),
  requestedItems: z.array(z.strictObject({
    criterion: CriterionIdSchema,
    itemId: IdentifierSchema,
  })),
}).superRefine((request, context) => {
  const expected = semanticAssessmentCacheKey(request);
  if (request.cacheKey !== expected) {
    context.addIssue({ code: "custom", path: ["cacheKey"], message: "Cache key must bind the full model, prompt, input, and configuration hashes." });
  }
});
export type FrozenSemanticAssessmentRequest = z.infer<typeof FrozenSemanticAssessmentRequestSchema>;

export const FrozenSemanticAssessmentResultSchema = z.strictObject({
  cacheKey: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  observations: z.array(z.strictObject({
    criterion: CriterionIdSchema,
    itemId: IdentifierSchema,
    state: z.enum(["present", "missing", "unknown", "contradicted"]),
    evidenceIds: z.array(EvidenceIdSchema),
    finding: DescriptionSchema,
  })),
});
export type FrozenSemanticAssessmentResult = z.infer<typeof FrozenSemanticAssessmentResultSchema>;

export interface FrozenSemanticAssessor {
  assess(request: Readonly<FrozenSemanticAssessmentRequest>): Promise<unknown>;
}

export interface FrozenSemanticAssessmentCache {
  get(cacheKey: string): unknown | undefined;
  set(cacheKey: string, value: FrozenSemanticAssessmentResult): void;
}

export function semanticAssessmentCacheKey(input: {
  modelHash: string;
  promptHash: string;
  inputHash: string;
  configHash: string;
  allowedEvidenceIds: readonly string[];
  requestedItems: readonly { criterion: CriterionId; itemId: string }[];
}): string {
  return hashScoringSpec({
    version: "frozen-semantic-assessor-v2",
    modelHash: input.modelHash,
    promptHash: input.promptHash,
    inputHash: input.inputHash,
    configHash: input.configHash,
    allowedEvidenceIds: [...input.allowedEvidenceIds].sort(),
    requestedItems: [...input.requestedItems]
      .map((item) => ({ criterion: item.criterion, itemId: item.itemId }))
      .sort((left, right) => {
        const leftKey = `${left.criterion}:${left.itemId}`;
        const rightKey = `${right.criterion}:${right.itemId}`;
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
      }),
  });
}

function unknownSemanticResult(request: FrozenSemanticAssessmentRequest, reason: string): FrozenSemanticAssessmentResult {
  return {
    cacheKey: request.cacheKey,
    observations: request.requestedItems.map((item) => ({
      ...item,
      state: "unknown",
      evidenceIds: [],
      finding: reason,
    })),
  };
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      deepFreeze(entry);
    }
    Object.freeze(value);
  }
  return value;
}

function validSemanticResult(
  request: FrozenSemanticAssessmentRequest,
  input: unknown,
): FrozenSemanticAssessmentResult | null {
  const parsed = FrozenSemanticAssessmentResultSchema.safeParse(input);
  if (!parsed.success || parsed.data.cacheKey !== request.cacheKey
    || parsed.data.observations.length !== request.requestedItems.length) {
    return null;
  }
  const allowed = new Set(request.allowedEvidenceIds);
  const requested = new Set(request.requestedItems.map((item) => `${item.criterion}:${item.itemId}`));
  const actual = parsed.data.observations.map((observation) => `${observation.criterion}:${observation.itemId}`);
  if (new Set(actual).size !== actual.length || actual.some((item) => !requested.has(item))
    || parsed.data.observations.some((observation) =>
      observation.evidenceIds.some((evidenceId) => !allowed.has(evidenceId)))) {
    return null;
  }
  return parsed.data;
}

export async function runFrozenSemanticAssessor(input: {
  assessor: FrozenSemanticAssessor;
  cache: FrozenSemanticAssessmentCache;
  request: FrozenSemanticAssessmentRequest;
}): Promise<FrozenSemanticAssessmentResult> {
  const request = FrozenSemanticAssessmentRequestSchema.parse(input.request);
  const cached = input.cache.get(request.cacheKey);
  if (cached !== undefined) {
    const valid = validSemanticResult(request, cached);
    if (valid !== null) return valid;
  }
  try {
    const frozenRequest = deepFreeze(structuredClone(request));
    const result = validSemanticResult(request, await input.assessor.assess(frozenRequest));
    if (result === null) {
      return unknownSemanticResult(request, "Semantic assessment failed strict evidence-ID or cache-key validation.");
    }
    input.cache.set(request.cacheKey, result);
    return result;
  } catch {
    return unknownSemanticResult(request, "Semantic assessment failed; affected checklist items remain unknown.");
  }
}
