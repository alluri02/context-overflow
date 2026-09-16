import { z } from "zod";
import { scoreSufficiency, SufficiencyReportSchema } from "./sufficiency.js";
import type { SufficiencyInput, SufficiencyReport } from "./sufficiency.js";
import type { ArtifactType, Intent, Readiness } from "./contracts.js";

export const EvidenceGateSchema = z.strictObject({
  method: z.literal("evidence-gate-v1"),
  decision: z.enum(["proceed", "gather-more-evidence"]),
  /**
   * What the agent is being asked to do with this context.
   *
   * `read` covers answering a question or explaining something: nothing leaves the chat,
   * so a weak case costs the developer a paragraph. `write` covers editing files,
   * opening a pull request, or any other durable action: a weak case costs review time,
   * a revert, and sometimes an incident.
   */
  requestedAction: z.enum(["read", "write"]).default("read"),
  /**
   * Whether this decision merely informs, warns, or actually withholds the action.
   *
   * The gate is deliberately asymmetric: advisory when the developer is reading,
   * enforced only when the agent is writing. Nobody is interrupted for asking a
   * question; the brakes engage only when an agent is about to take a durable action.
   *
   * Enforcement on a durable action is graduated by verdict, because blocking and
   * warning answer different failures. `blocking` means the evidence is insufficient:
   * the cause is not present at all, so a change grounded in it would be a guess.
   * `caution` means the evidence is partial: the cause is present but the case is
   * incomplete, so the action proceeds and the incompleteness is recorded. Blocking a
   * 92-percent case would train people to reach for the override, which is how a
   * control becomes noise.
   */
  enforcement: z.enum(["advisory", "caution", "blocking"]).default("advisory"),
  /**
   * Records that a human chose to act despite a blocking decision. An override never
   * changes `decision` or `enforcement`, only the audit trail, so the refusal stays on
   * the record and remains reviewable months later.
   */
  override: z.strictObject({
    actor: z.string().min(1).max(128),
    at: z.iso.datetime({ offset: true }),
    reason: z.string().min(1).max(512).nullable(),
  }).nullable().default(null),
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
  const expected = gate.decision === "proceed" || gate.requestedAction === "read"
    ? "advisory"
    : gate.sufficiency.verdict === "insufficient" ? "blocking" : "caution";
  if (gate.enforcement !== expected) {
    context.addIssue({
      code: "custom",
      path: ["enforcement"],
      message: "A question is always informed; a durable action is blocked only on insufficient evidence and cautioned when the case is merely incomplete.",
    });
  }
  if (gate.override !== null && gate.enforcement !== "blocking") {
    context.addIssue({
      code: "custom",
      path: ["override"],
      message: "An override is only meaningful when the gate actually withheld an action.",
    });
  }
});

export type EvidenceGate = z.infer<typeof EvidenceGateSchema>;

export type RequestedAction = EvidenceGate["requestedAction"];
export type GateOverride = NonNullable<EvidenceGate["override"]>;

export interface GateInput extends SufficiencyInput {
  readonly sourceTypes: readonly ArtifactType[];
  readonly estimatedContextTokens: number;
  readonly requestedAction?: RequestedAction;
  readonly override?: GateOverride;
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
  readonly workflow?: SufficiencyInput["workflow"];
  readonly requestedAction?: RequestedAction;
  readonly override?: GateOverride;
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
  const requestedAction = input.requestedAction ?? "read";
  const enforcement = decision === "proceed" || requestedAction === "read"
    ? "advisory"
    : sufficiency.verdict === "insufficient" ? "blocking" : "caution";
  if (decision === "proceed") {
    reasons.push(`Every required evidence class for a ${sufficiency.profile} task is present, cited and integrity-checked.`);
  } else {
    reasons.push("A stronger model cannot recover missing facts; sufficiency never grants approval.");
  }
  if (enforcement === "blocking") {
    reasons.push("This is a durable action and the cause is not present at all, so it is withheld until the named evidence is supplied. Asking a question with the same context is never refused.");
  }
  if (enforcement === "caution") {
    reasons.push("Proceed with caution: the cause is present but the case is incomplete, so this durable action is allowed and its incompleteness is recorded rather than withheld.");
  }
  return EvidenceGateSchema.parse({
    method: "evidence-gate-v1",
    decision,
    requestedAction,
    enforcement,
    override: enforcement === "blocking" ? input.override ?? null : null,
    statement: sufficiency.statement,
    reasons,
    sufficiency,
    inputs,
    uncertainty: "An evidence-coverage decision, not approval, a model choice, a price quote, or a guarantee of diagnostic accuracy. A stronger model cannot compensate for missing evidence.",
  });
}

/**
 * True when the caller may proceed: the evidence supports the action, the gate was
 * advisory or cautionary, or a human explicitly accepted the risk of a withheld one.
 * The recorded decision is unchanged either way.
 */
export function isPermitted(gate: EvidenceGate): boolean {
  return gate.enforcement !== "blocking" || gate.override !== null;
}
