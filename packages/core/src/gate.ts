import { z } from "zod";
import { scoreSufficiency, SufficiencyReportSchema } from "./sufficiency.js";
import type { SufficiencyInput, SufficiencyReport } from "./sufficiency.js";
import type { ArtifactType, Intent, Readiness } from "./contracts.js";

export const EvidenceGateSchema = z.strictObject({
  method: z.literal("evidence-gate-v1"),
  decision: z.enum(["proceed", "gather-more-evidence"]),
  statement: z.string().min(1),
  reasons: z.array(z.string().min(1)).min(1),
  sufficiency: SufficiencyReportSchema,
  inputs: z.strictObject({
    integrity: z.enum(["validated", "unvalidated", "failed"]),
    readiness: z.enum(["unvalidated", "ready", "needs-evidence", "blocked"]),
    sourceCount: z.number().int().nonnegative(),
    unknownSources: z.number().int().nonnegative(),
    codeOrDiffSources: z.number().int().nonnegative(),
    evidenceCount: z.number().int().nonnegative(),
    estimatedContextTokens: z.number().int().nonnegative(),
    intent: z.enum(["diagnose", "explain", "summarize", "review", "implement"]).nullable(),
  }),
  uncertainty: z.literal(
    "An evidence-coverage decision, not approval, a model choice, a price quote, or a guarantee of diagnostic accuracy. A stronger model cannot compensate for missing evidence.",
  ),
}).superRefine((gate, context) => {
  if (gate.decision === "proceed"
    && (gate.inputs.integrity !== "validated" || gate.inputs.readiness !== "ready"
      || gate.inputs.unknownSources > 0 || gate.sufficiency.verdict !== "sufficient")) {
    context.addIssue({ code: "custom", path: ["decision"], message: "Proceeding requires validated integrity, ready readiness, recognized sources, and sufficient evidence." });
  }
});

export type EvidenceGate = z.infer<typeof EvidenceGateSchema>;

export interface GateInput extends SufficiencyInput {
  readonly sourceTypes: readonly ArtifactType[];
  readonly estimatedContextTokens: number;
}

export function evaluateEvidenceGate(input: GateInput): EvidenceGate {
  const sufficiency = scoreSufficiency(input);
  return gateFor(sufficiency, input);
}

export function gateFor(sufficiency: SufficiencyReport, input: {
  readonly integrity: "validated" | "unvalidated" | "failed";
  readonly readiness: Readiness;
  readonly sourceTypes: readonly ArtifactType[];
  readonly evidence: readonly unknown[];
  readonly estimatedContextTokens: number;
  readonly intent: Intent | null;
}): EvidenceGate {
  const inputs = EvidenceGateSchema.shape.inputs.parse({
    integrity: input.integrity,
    readiness: input.readiness.status,
    sourceCount: input.sourceTypes.length,
    unknownSources: input.sourceTypes.filter((type) => type === "unknown").length,
    codeOrDiffSources: input.sourceTypes.filter((type) => type === "source" || type === "diff").length,
    evidenceCount: input.evidence.length,
    estimatedContextTokens: input.estimatedContextTokens,
    intent: input.intent,
  });
  const reasons: string[] = [];
  if (inputs.integrity !== "validated") {
    reasons.push("Validate exact source and payload integrity before an agent reasons over this context.");
  }
  if (inputs.readiness !== "ready") {
    reasons.push("Resolve missing, conflicting, truncated or unrecognized evidence before reasoning.");
  }
  if (inputs.sourceCount === 0 || inputs.unknownSources > 0) {
    reasons.push("Supply identified, recognized sources rather than treating unknown or absent input as ready.");
  }
  for (const requirement of sufficiency.requirements) {
    if (requirement.status !== "present") {
      reasons.push(`${requirement.label}: ${requirement.finding}`);
    }
  }
  const decision = reasons.length === 0 && sufficiency.verdict === "sufficient" ? "proceed" : "gather-more-evidence";
  if (decision === "proceed") {
    reasons.push(`Every required evidence class for a ${sufficiency.profile} task is present, cited and integrity-checked.`);
  } else {
    reasons.push("A stronger model cannot recover missing facts; sufficiency never grants approval.");
  }
  return EvidenceGateSchema.parse({
    method: "evidence-gate-v1",
    decision,
    statement: sufficiency.statement,
    reasons,
    sufficiency,
    inputs,
    uncertainty: "An evidence-coverage decision, not approval, a model choice, a price quote, or a guarantee of diagnostic accuracy. A stronger model cannot compensate for missing evidence.",
  });
}
