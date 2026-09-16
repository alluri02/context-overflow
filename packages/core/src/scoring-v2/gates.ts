import { z } from "zod";
import { DescriptionSchema } from "../source.js";
import {
  AppliedCapSchema,
  HardGateFindingSchema,
  ScoreCapIdSchema,
} from "./contracts.js";
import type { AppliedCap, HardGateFinding, ScoringProfile } from "./contracts.js";

export const HardGateSignalsSchema = z.strictObject({
  wrongSubjectRevisionRunArtifact: z.boolean().default(false),
  unverifiableDecisiveProvenance: z.boolean().default(false),
  secretSensitiveContent: z.boolean().default(false),
  untrustedContentUsedAsAuthority: z.boolean().default(false),
  unresolvedDecisiveContradiction: z.enum(["none", "material", "decisive"]).default("none"),
  failedIntegrity: z.boolean().default(false),
  protectedEvidenceMutation: z.boolean().default(false),
  reasons: z.partialRecord(z.string(), DescriptionSchema).default({}),
  evidenceIds: z.partialRecord(z.string(), z.array(DescriptionSchema)).default({}),
});
export type HardGateSignals = z.infer<typeof HardGateSignalsSchema>;

export const CapSignalsSchema = z.strictObject({
  hasObjectiveOrDecisiveArtifact: z.boolean().default(true),
  hasExpectedTargetIdentity: z.boolean().default(true),
  hasReproductionOrImmutableOccurrence: z.boolean().default(true),
  materiallyTruncated: z.boolean().default(false),
  permissionOrDataExpansion: z.boolean().default(false),
  hasPermissionAnalysisAndNegativeTests: z.boolean().default(true),
  handoffHasRepoRefValidationAndWorkState: z.boolean().default(true),
});
export type CapSignals = z.infer<typeof CapSignalsSchema>;

function finding(
  signals: HardGateSignals,
  id: HardGateFinding["id"],
  effect: HardGateFinding["effect"],
  defaultReason: string,
  capPercent: number | null = null,
): HardGateFinding {
  return HardGateFindingSchema.parse({
    id,
    effect,
    capPercent,
    reason: signals.reasons[id] ?? defaultReason,
    evidenceIds: signals.evidenceIds[id] ?? [],
  });
}

export function evaluateHardGates(input: HardGateSignals): HardGateFinding[] {
  const signals = HardGateSignalsSchema.parse(input);
  const findings: HardGateFinding[] = [];
  if (signals.wrongSubjectRevisionRunArtifact) {
    findings.push(finding(signals, "wrong-subject-revision-run-artifact", "block", "Decisive evidence belongs to the wrong subject, revision, run, or artifact."));
  }
  if (signals.unverifiableDecisiveProvenance) {
    findings.push(finding(signals, "unverifiable-decisive-provenance", "block", "Decisive evidence provenance cannot be verified."));
  }
  if (signals.secretSensitiveContent) {
    findings.push(finding(signals, "secret-sensitive-quarantine", "quarantine", "Sensitive or secret-bearing evidence must be quarantined before use."));
  }
  if (signals.untrustedContentUsedAsAuthority) {
    findings.push(finding(signals, "untrusted-content-as-authority", "block", "Untrusted evidence content cannot act as policy or tool authority."));
  }
  if (signals.unresolvedDecisiveContradiction === "material") {
    findings.push(finding(signals, "unresolved-decisive-contradiction", "cap", "A material contradiction remains unresolved.", 39));
  } else if (signals.unresolvedDecisiveContradiction === "decisive") {
    findings.push(finding(signals, "unresolved-decisive-contradiction", "block", "A decisive contradiction remains unresolved."));
  }
  if (signals.failedIntegrity) {
    findings.push(finding(signals, "failed-integrity", "block", "Evidence integrity validation failed."));
  }
  if (signals.protectedEvidenceMutation) {
    findings.push(finding(signals, "protected-evidence-mutation", "block", "Protected evidence changed during preparation."));
  }
  return findings;
}

function cap(id: z.infer<typeof ScoreCapIdSchema>, maxPercent: number, reason: string): AppliedCap {
  return AppliedCapSchema.parse({ id, maxPercent, reason });
}

export function evaluateScoreCaps(input: {
  profile: ScoringProfile;
  currentValidation: boolean;
  capSignals: CapSignals;
  hardGates: readonly HardGateFinding[];
}): AppliedCap[] {
  const signals = CapSignalsSchema.parse(input.capSignals);
  const caps: AppliedCap[] = [];
  if (!signals.hasObjectiveOrDecisiveArtifact) {
    caps.push(cap("no-objective-artifact", 29, "No objective or decisive observed artifact is present."));
  }
  if (!signals.hasExpectedTargetIdentity) {
    caps.push(cap("missing-target-identity", 49, "Expected target identity is missing."));
  }
  if (!signals.hasReproductionOrImmutableOccurrence) {
    caps.push(cap("no-reproduction-or-immutable-occurrence", 49, "Neither a reproduction nor an immutable observed occurrence is present."));
  }
  if (signals.materiallyTruncated) {
    caps.push(cap("material-truncation", 59, "Material evidence is truncated."));
  }
  if ((input.profile === "source-diff-review" || input.profile === "implementation-request") && !input.currentValidation) {
    caps.push(cap("missing-current-validation", 69, "Review or implementation evidence lacks validation against the current target."));
  }
  if (signals.permissionOrDataExpansion && !signals.hasPermissionAnalysisAndNegativeTests) {
    caps.push(cap("permission-expansion-without-analysis", 49, "Permission or data-access expansion lacks analysis and negative tests."));
  }
  if (input.profile === "continue-work-handoff" && !signals.handoffHasRepoRefValidationAndWorkState) {
    caps.push(cap("incomplete-handoff", 49, "Handoff lacks repository/ref, validation, or completed-versus-remaining state."));
  }
  if (input.hardGates.some((gate) => gate.id === "unresolved-decisive-contradiction" && gate.effect === "cap")) {
    caps.push(cap("unresolved-decisive-contradiction", 39, "A material decisive contradiction remains unresolved."));
  }
  return caps;
}
