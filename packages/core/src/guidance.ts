import { z } from "zod";
import type { ArtifactType, Intent, Readiness } from "./contracts.js";

export const ModelGuidanceSchema = z.strictObject({
  method: z.literal("evidence-first-v1"),
  tier: z.enum(["Auto", "Fast", "Deep", "Gather More Evidence"]),
  reasons: z.array(z.string().min(1)).min(1),
  uncertainty: z.literal("Heuristic guidance, not approval, a model switch, a price quote, or a guarantee of diagnostic accuracy."),
  inputs: z.strictObject({
    integrity: z.enum(["validated", "unvalidated", "failed"]),
    readiness: z.enum(["unvalidated", "ready", "needs-evidence", "blocked"]),
    sourceCount: z.number().int().nonnegative(),
    unknownSources: z.number().int().nonnegative(),
    codeOrDiffSources: z.number().int().nonnegative(),
    evidenceCount: z.number().int().nonnegative(),
    requiredEvidenceMissing: z.boolean(),
    estimatedContextTokens: z.number().int().nonnegative(),
    intent: z.enum(["diagnose", "explain", "summarize", "review", "implement"]).nullable(),
  }),
});

export type ModelGuidance = z.infer<typeof ModelGuidanceSchema>;

export interface GuidanceInput {
  integrity: ModelGuidance["inputs"]["integrity"];
  readiness: Readiness;
  sourceTypes: readonly ArtifactType[];
  evidenceCount: number;
  requiredEvidenceMissing?: boolean;
  estimatedContextTokens: number;
  intent: Intent | null;
}

export function recommendModelTier(input: GuidanceInput): ModelGuidance {
  const inputs = ModelGuidanceSchema.shape.inputs.parse({
    integrity: input.integrity,
    readiness: input.readiness.status,
    sourceCount: input.sourceTypes.length,
    unknownSources: input.sourceTypes.filter((type) => type === "unknown").length,
    codeOrDiffSources: input.sourceTypes.filter((type) => type === "source" || type === "diff").length,
    evidenceCount: input.evidenceCount,
    requiredEvidenceMissing: input.requiredEvidenceMissing ?? false,
    estimatedContextTokens: input.estimatedContextTokens,
    intent: input.intent,
  });
  let tier: ModelGuidance["tier"];
  const reasons: string[] = [];
  if (inputs.integrity !== "validated" || inputs.readiness !== "ready"
    || inputs.evidenceCount === 0 || inputs.requiredEvidenceMissing || inputs.sourceCount === 0 || inputs.unknownSources > 0) {
    tier = "Gather More Evidence";
    if (inputs.integrity !== "validated") reasons.push("Validate exact source and payload integrity before choosing a model tier.");
    if (inputs.readiness !== "ready") reasons.push("Resolve missing, conflicting, truncated or unrecognized evidence before reasoning.");
    if (inputs.evidenceCount === 0 || inputs.requiredEvidenceMissing) reasons.push("Required diagnostic evidence is absent or has not survived the evidence gate.");
    if (inputs.sourceCount === 0 || inputs.unknownSources > 0) reasons.push("Supply identified, recognized sources rather than treating unknown or absent input as ready.");
    reasons.push("A stronger model cannot recover missing facts; readiness never grants approval.");
  } else if (inputs.sourceCount > 1 || inputs.codeOrDiffSources > 0
    || inputs.estimatedContextTokens > 8192 || inputs.intent === "review" || inputs.intent === "implement") {
    tier = "Deep";
    if (inputs.sourceCount > 1) reasons.push("The ready task requires relating multiple independently identified sources.");
    if (inputs.codeOrDiffSources > 0) reasons.push("The ready context contains code or a diff requiring causal or change reasoning.");
    if (inputs.estimatedContextTokens > 8192) reasons.push("The complete payload exceeds the declared 8192 estimated-token complexity threshold.");
    if (inputs.intent === "review" || inputs.intent === "implement") reasons.push("The task intent involves change analysis rather than a single diagnostic observation.");
  } else if (inputs.sourceCount === 1 && inputs.evidenceCount <= 16 && inputs.estimatedContextTokens <= 4096
    && (inputs.intent === "diagnose" || inputs.intent === "explain")) {
    tier = "Fast";
    reasons.push("A ready, single-source diagnostic/explanation task has at most 16 protected occurrences and 4096 estimated context tokens.");
  } else {
    tier = "Auto";
    reasons.push("Evidence is basically ready, but the deterministic simple/complex thresholds do not justify a more specific tier.");
  }
  return ModelGuidanceSchema.parse({
    method: "evidence-first-v1", tier, reasons, inputs,
    uncertainty: "Heuristic guidance, not approval, a model switch, a price quote, or a guarantee of diagnostic accuracy.",
  });
}
