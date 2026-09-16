import { z } from "zod";
import { EvidenceIdSchema } from "../contracts.js";
import { DescriptionSchema, HashSchema, IdentifierSchema, SourceRangeSchema, hashText } from "../source.js";

export const SCORING_V2_METHOD = "developer-workflow-evidence-sufficiency-v2" as const;
export const SCORING_V2_SCHEMA_VERSION = 2 as const;

export const ScoringProfileSchema = z.enum([
  "test-failure",
  "runtime-exception",
  "build-ci-failure",
  "operational-incident",
  "source-diff-review",
  "implementation-request",
  "explanation",
  "continue-work-handoff",
]);
export type ScoringProfile = z.infer<typeof ScoringProfileSchema>;

export const CriterionIdSchema = z.enum(["I", "D", "P", "R", "C", "E", "V", "N", "T", "H"]);
export type CriterionId = z.infer<typeof CriterionIdSchema>;

export const CriterionApplicabilitySchema = z.enum(["required", "optional", "not-applicable"]);
export type CriterionApplicability = z.infer<typeof CriterionApplicabilitySchema>;

export const CriterionStateSchema = z.enum([
  "present",
  "missing-required",
  "unknown",
  "not-applicable",
  "contradicted",
]);
export type CriterionState = z.infer<typeof CriterionStateSchema>;

export const CriterionValuePermilleSchema = z.union([
  z.literal(0),
  z.literal(250),
  z.literal(500),
  z.literal(750),
  z.literal(1000),
]);
export type CriterionValuePermille = z.infer<typeof CriterionValuePermilleSchema>;

export const WeightBasisPointsSchema = z.number().int().min(0).max(10_000);
export const PercentSchema = z.number().int().min(0).max(100);
export const PermilleSchema = z.number().int().min(0).max(1000);

export const ScoringPhaseSchema = z.enum(["raw", "prepared"]);
export type ScoringPhase = z.infer<typeof ScoringPhaseSchema>;

export const EvidenceProvenanceSchema = z.strictObject({
  evidenceId: EvidenceIdSchema,
  artifactId: IdentifierSchema,
  artifactName: DescriptionSchema,
  artifactHash: HashSchema,
  contentHash: HashSchema,
  range: SourceRangeSchema,
  revision: DescriptionSchema.nullable(),
  runId: DescriptionSchema.nullable(),
  capturedAt: z.iso.datetime({ offset: true }).nullable(),
  relationship: z.enum(["direct", "derived", "correlated", "contrasting"]),
});
export type EvidenceProvenance = z.infer<typeof EvidenceProvenanceSchema>;

export const SourceLineageSchema = z.strictObject({
  lineageId: HashSchema,
  sourceSnapshotHash: HashSchema,
  parentSnapshotHash: HashSchema.nullable(),
});
export type SourceLineage = z.infer<typeof SourceLineageSchema>;

export const CriterionAssessmentSchema = z.strictObject({
  criterion: CriterionIdSchema,
  applicability: CriterionApplicabilitySchema,
  state: CriterionStateSchema,
  zeroPermitted: z.boolean(),
  valuePermille: CriterionValuePermilleSchema.nullable(),
  lowerPermille: CriterionValuePermilleSchema,
  upperPermille: CriterionValuePermilleSchema,
  assessedItems: z.number().int().nonnegative(),
  totalItems: z.number().int().nonnegative(),
  evidenceIds: z.array(EvidenceIdSchema),
  finding: DescriptionSchema,
}).superRefine((assessment, context) => {
  if (assessment.lowerPermille > assessment.upperPermille) {
    context.addIssue({ code: "custom", path: ["upperPermille"], message: "Upper bound cannot be below the lower bound." });
  }
  if (assessment.assessedItems > assessment.totalItems) {
    context.addIssue({ code: "custom", path: ["assessedItems"], message: "Assessed items cannot exceed total items." });
  }
  if (new Set(assessment.evidenceIds).size !== assessment.evidenceIds.length) {
    context.addIssue({ code: "custom", path: ["evidenceIds"], message: "Evidence IDs must be distinct." });
  }
  if (assessment.state === "unknown") {
    if (assessment.valuePermille !== null) {
      context.addIssue({ code: "custom", path: ["valuePermille"], message: "Unknown criteria have bounds, not a point value." });
    }
  } else if (assessment.valuePermille === null
    || assessment.lowerPermille !== assessment.valuePermille
    || assessment.upperPermille !== assessment.valuePermille) {
    context.addIssue({ code: "custom", path: ["valuePermille"], message: "Assessed criteria must have one exact point value." });
  }
  if (assessment.state === "not-applicable"
    && (assessment.applicability !== "not-applicable" || assessment.valuePermille !== 0 || !assessment.zeroPermitted)) {
    context.addIssue({ code: "custom", path: ["state"], message: "Only predeclared not-applicable criteria may be excluded, with zero value." });
  }
  if ((assessment.state === "contradicted" || assessment.state === "missing-required")
    && (assessment.valuePermille !== 0 || assessment.lowerPermille !== 0 || assessment.upperPermille !== 0)) {
    context.addIssue({ code: "custom", path: ["valuePermille"], message: "Contradicted and missing-required criteria receive zero credit." });
  }
  if (assessment.state === "present" && assessment.valuePermille === 0
    && (!assessment.zeroPermitted || assessment.applicability !== "optional")) {
    context.addIssue({ code: "custom", path: ["valuePermille"], message: "A present zero is allowed only for a rubric-declared optional criterion." });
  }
  if (assessment.state === "present" && assessment.valuePermille !== 0 && assessment.zeroPermitted) {
    context.addIssue({ code: "custom", path: ["zeroPermitted"], message: "Zero permission is only recorded when the exact value is zero." });
  }
});
export type CriterionAssessment = z.infer<typeof CriterionAssessmentSchema>;

export const ScoreGroupIdSchema = z.enum(["task-definition", "evidence-closure", "assurance"]);
export type ScoreGroupId = z.infer<typeof ScoreGroupIdSchema>;

export const GroupSubscoreSchema = z.strictObject({
  id: ScoreGroupIdSchema,
  criteria: z.array(CriterionIdSchema).min(1),
  weightBps: WeightBasisPointsSchema,
  assessedWeightBps: WeightBasisPointsSchema,
  lowerPermille: PermilleSchema,
  upperPermille: PermilleSchema,
});
export type GroupSubscore = z.infer<typeof GroupSubscoreSchema>;

export const HardGateIdSchema = z.enum([
  "wrong-subject-revision-run-artifact",
  "unverifiable-decisive-provenance",
  "secret-sensitive-quarantine",
  "untrusted-content-as-authority",
  "unresolved-decisive-contradiction",
  "failed-integrity",
  "protected-evidence-mutation",
]);
export type HardGateId = z.infer<typeof HardGateIdSchema>;

export const GateEffectSchema = z.enum(["warn", "cap", "block", "quarantine"]);
export type GateEffect = z.infer<typeof GateEffectSchema>;

export const HardGateFindingSchema = z.strictObject({
  id: HardGateIdSchema,
  effect: GateEffectSchema,
  capPercent: PercentSchema.nullable(),
  reason: DescriptionSchema,
  evidenceIds: z.array(EvidenceIdSchema),
});
export type HardGateFinding = z.infer<typeof HardGateFindingSchema>;

export const ScoreCapIdSchema = z.enum([
  "no-objective-artifact",
  "missing-target-identity",
  "no-reproduction-or-immutable-occurrence",
  "material-truncation",
  "missing-current-validation",
  "permission-expansion-without-analysis",
  "incomplete-handoff",
  "unresolved-decisive-contradiction",
]);
export type ScoreCapId = z.infer<typeof ScoreCapIdSchema>;

export const AppliedCapSchema = z.strictObject({
  id: ScoreCapIdSchema,
  maxPercent: PercentSchema,
  reason: DescriptionSchema,
});
export type AppliedCap = z.infer<typeof AppliedCapSchema>;

export const SufficiencyVerdictV2Schema = z.enum([
  "insufficient",
  "triage-only",
  "conditional",
  "actionable",
  "strong",
]);
export type SufficiencyVerdictV2 = z.infer<typeof SufficiencyVerdictV2Schema>;

export const EffectiveVerdictV2Schema = z.enum([
  "insufficient",
  "triage-only",
  "conditional",
  "actionable",
  "strong",
  "blocked",
  "quarantined",
]);
export type EffectiveVerdictV2 = z.infer<typeof EffectiveVerdictV2Schema>;

export const RequestedActionV2Schema = z.enum([
  "read",
  "ephemeral-write",
  "durable-write",
  "permission-data-expansion",
]);
export type RequestedActionV2 = z.infer<typeof RequestedActionV2Schema>;

export const ScoringCompositeSchema = z.strictObject({
  lowerPermille: PermilleSchema,
  upperPermille: PermilleSchema,
  percent: PercentSchema,
  assessedWeightBps: WeightBasisPointsSchema,
});
export type ScoringComposite = z.infer<typeof ScoringCompositeSchema>;

export const SufficiencyV2ReportSchema = z.strictObject({
  method: z.literal(SCORING_V2_METHOD),
  schemaVersion: z.literal(SCORING_V2_SCHEMA_VERSION),
  phase: ScoringPhaseSchema,
  profile: ScoringProfileSchema,
  profileVersion: DescriptionSchema,
  profileHash: HashSchema,
  rubricVersion: DescriptionSchema,
  rubricHash: HashSchema,
  scoringSpecVersion: DescriptionSchema,
  scoringSpecHash: HashSchema,
  lineage: SourceLineageSchema,
  criteria: z.array(CriterionAssessmentSchema).length(CriterionIdSchema.options.length),
  groups: z.array(GroupSubscoreSchema).length(ScoreGroupIdSchema.options.length),
  uncappedComposite: ScoringCompositeSchema,
  composite: ScoringCompositeSchema,
  caps: z.array(AppliedCapSchema),
  hardGates: z.array(HardGateFindingSchema),
  verdict: SufficiencyVerdictV2Schema,
  effectivePercent: PercentSchema.nullable(),
  effectiveVerdict: EffectiveVerdictV2Schema,
  requestedAction: RequestedActionV2Schema,
  currentValidation: z.boolean(),
  explicitlyAuthorized: z.boolean(),
  autonomousDurableAction: z.boolean(),
  provenance: z.array(EvidenceProvenanceSchema),
  uncertainty: z.literal(
    "A deterministic evidence-sufficiency score, not probability, correctness, model confidence, model quality, or approval.",
  ),
}).superRefine((report, context) => {
  const criterionIds = report.criteria.map((criterion) => criterion.criterion);
  if (new Set(criterionIds).size !== CriterionIdSchema.options.length
    || CriterionIdSchema.options.some((criterion) => !criterionIds.includes(criterion))) {
    context.addIssue({ code: "custom", path: ["criteria"], message: "Every criterion must appear exactly once." });
  }
  const provenanceIds = report.provenance.map((entry) => entry.evidenceId);
  if (new Set(provenanceIds).size !== provenanceIds.length) {
    context.addIssue({ code: "custom", path: ["provenance"], message: "Evidence provenance entries must be unique." });
  }
  const cited = new Set([
    ...report.criteria.flatMap((criterion) => criterion.evidenceIds),
    ...report.hardGates.flatMap((gate) => gate.evidenceIds),
  ]);
  const supplied = new Set(provenanceIds);
  for (const evidenceId of cited) {
    if (!supplied.has(evidenceId)) {
      context.addIssue({ code: "custom", path: ["provenance"], message: `Missing provenance for ${evidenceId}.` });
    }
  }
  if (report.composite.lowerPermille > report.composite.upperPermille
    || report.uncappedComposite.lowerPermille > report.uncappedComposite.upperPermille) {
    context.addIssue({ code: "custom", path: ["composite"], message: "Composite upper bound cannot be below its lower bound." });
  }
  if (report.composite.percent !== Math.floor((report.composite.lowerPermille + 5) / 10)) {
    context.addIssue({ code: "custom", path: ["composite", "percent"], message: "Percent must use round-half-up from the conservative lower permille bound." });
  }
  const blocked = report.hardGates.some((gate) => gate.effect === "block" || gate.effect === "quarantine");
  const quarantined = report.hardGates.some((gate) => gate.effect === "quarantine");
  if (quarantined && (report.effectivePercent !== null || report.effectiveVerdict !== "quarantined")) {
    context.addIssue({ code: "custom", path: ["effectiveVerdict"], message: "Quarantined evidence has no effective score." });
  } else if (!quarantined && blocked && (report.effectivePercent !== null || report.effectiveVerdict !== "blocked")) {
    context.addIssue({ code: "custom", path: ["effectiveVerdict"], message: "Blocked evidence has no effective score." });
  } else if (!blocked && (report.effectivePercent !== report.composite.percent || report.effectiveVerdict !== report.verdict)) {
    context.addIssue({ code: "custom", path: ["effectiveVerdict"], message: "Ungated effective score must match the capped composite." });
  }
  if (report.autonomousDurableAction && (blocked
    || report.requestedAction !== "durable-write"
    || report.composite.percent < 80
    || !report.currentValidation
    || !report.explicitlyAuthorized)) {
    context.addIssue({ code: "custom", path: ["autonomousDurableAction"], message: "Autonomous durable action prerequisites are not met." });
  }
});
export type SufficiencyV2Report = z.infer<typeof SufficiencyV2ReportSchema>;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function hashScoringSpec(value: unknown): string {
  return hashText(canonicalJson(value));
}

export class ScoringV2Error extends Error {
  override readonly name = "ScoringV2Error";
}
