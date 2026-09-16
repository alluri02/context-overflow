import { z } from "zod";
import { DescriptionSchema, HashSchema } from "../source.js";
import {
  CriterionAssessmentSchema,
  CriterionIdSchema,
  CapSignalsSchema,
  EvidenceProvenanceSchema,
  HardGateSignalsSchema,
  PROFILE_SPEC_VERSION,
  ProfileSelectionV2Schema,
  RequestedActionV2Schema,
  RubricDescriptorSchema,
  SCORING_V2_METHOD,
  SCORING_V2_SCHEMA_VERSION,
  SCORING_SPEC_DEFINITION,
  SCORING_SPEC_VERSION,
  ScoringPhaseSchema,
  ScoringProfileSchema,
  ScoringRepresentationSchema,
  ScoringTargetSchema,
  ValidationBindingSchema,
  ScoringV2Error,
  SourceLineageSchema,
  SufficiencyV2ReportSchema,
  TrustedFeatureSnapshotSchema,
  hashScoringSpec,
} from "./contracts.js";
import type {
  CriterionAssessment,
  CriterionId,
  GroupSubscore,
  SufficiencyV2Report,
  SufficiencyVerdictV2,
} from "./contracts.js";
import {
  evaluateHardGates,
  evaluateScoreCaps,
} from "./gates.js";
import { getScoringProfile, scoringProfileHash, weightFor } from "./profiles.js";

export const SCORING_SPEC = SCORING_SPEC_DEFINITION;
export const SCORING_SPEC_HASH = hashScoringSpec(SCORING_SPEC_DEFINITION);

export const SufficiencyV2InputSchema = z.strictObject({
  phase: ScoringPhaseSchema,
  validatedReduction: z.literal(true),
  integrity: z.literal("validated"),
  envelopeHash: HashSchema,
  profile: ScoringProfileSchema,
  profileSelection: ProfileSelectionV2Schema,
  target: ScoringTargetSchema,
  featureSnapshot: TrustedFeatureSnapshotSchema,
  featureSnapshotHash: HashSchema,
  representation: ScoringRepresentationSchema,
  validation: ValidationBindingSchema,
  rubric: RubricDescriptorSchema,
  rubricVersion: DescriptionSchema,
  rubricHash: HashSchema,
  lineage: SourceLineageSchema,
  criteria: z.array(CriterionAssessmentSchema).length(CriterionIdSchema.options.length),
  hardGateSignals: HardGateSignalsSchema,
  capSignals: CapSignalsSchema,
  requestedAction: RequestedActionV2Schema,
  currentValidation: z.boolean(),
  explicitlyAuthorized: z.boolean(),
  provenance: z.array(EvidenceProvenanceSchema),
}).superRefine((input, context) => {
  if (input.profileSelection.profile !== input.profile) {
    context.addIssue({ code: "custom", path: ["profileSelection"], message: "Profile selection must identify the scored profile." });
  }
  if (input.featureSnapshotHash !== input.featureSnapshot.snapshotHash) {
    context.addIssue({ code: "custom", path: ["featureSnapshotHash"], message: "Feature snapshot hash must match the complete trusted snapshot." });
  }
  if (input.rubric.profile !== input.profile || input.rubric.version !== input.rubricVersion
    || input.rubricHash !== hashScoringSpec(input.rubric)) {
    context.addIssue({ code: "custom", path: ["rubricHash"], message: "Rubric hash must bind the full rubric descriptor." });
  }
});
export type SufficiencyV2Input = z.input<typeof SufficiencyV2InputSchema>;

function divideRoundHalfUp(numerator: number, denominator: number): number {
  return Math.floor((numerator + Math.floor(denominator / 2)) / denominator);
}

function weightedPermille(
  criteria: readonly CriterionAssessment[],
  weights: ReadonlyMap<CriterionId, number>,
  bound: "lowerPermille" | "upperPermille",
  denominator: number,
): number {
  if (denominator === 0) {
    return 0;
  }
  const numerator = criteria.reduce((sum, criterion) =>
    sum + (weights.get(criterion.criterion) ?? 0) * criterion[bound], 0);
  return divideRoundHalfUp(numerator, denominator);
}

const GROUPS: readonly { id: GroupSubscore["id"]; criteria: readonly CriterionId[] }[] = [
  { id: "task-definition", criteria: ["I", "N", "H"] },
  { id: "evidence-closure", criteria: ["D", "R", "C", "E"] },
  { id: "assurance", criteria: ["P", "V", "T"] },
];

function groupedSubscores(
  criteria: readonly CriterionAssessment[],
  weights: ReadonlyMap<CriterionId, number>,
): GroupSubscore[] {
  return GROUPS.map((group) => {
    const groupCriteria = criteria.filter((assessment) => group.criteria.includes(assessment.criterion));
    const weightBps = group.criteria.reduce((sum, criterion) => sum + (weights.get(criterion) ?? 0), 0);
    const assessedWeightBps = groupCriteria.reduce((sum, criterion) =>
      sum + (criterion.state === "unknown" || criterion.state === "not-applicable"
        ? 0
        : weights.get(criterion.criterion) ?? 0), 0);
    return {
      id: group.id,
      criteria: [...group.criteria],
      weightBps,
      assessedWeightBps,
      lowerPermille: weightedPermille(groupCriteria, weights, "lowerPermille", weightBps),
      upperPermille: weightedPermille(groupCriteria, weights, "upperPermille", weightBps),
    };
  });
}

function verdictFor(percent: number): SufficiencyVerdictV2 {
  if (percent < 30) return "insufficient";
  if (percent < 50) return "triage-only";
  if (percent < 70) return "conditional";
  if (percent < 85) return "actionable";
  return "strong";
}

export function scoreEvidenceSufficiencyV2(input: SufficiencyV2Input): SufficiencyV2Report {
  const parsed = SufficiencyV2InputSchema.parse(input);
  const profile = getScoringProfile(parsed.profile);
  const weights = new Map(profile.criteria.map((criterion) => [criterion.criterion, criterion.weightBps]));
  const criteria = CriterionIdSchema.options.map((criterion) => {
    const assessment = parsed.criteria.find((entry) => entry.criterion === criterion);
    if (assessment === undefined) {
      throw new ScoringV2Error(`Missing criterion ${criterion}.`);
    }
    const declared = profile.criteria.find((entry) => entry.criterion === criterion);
    if (declared?.applicability !== assessment.applicability) {
      throw new ScoringV2Error(`Criterion ${criterion} applicability does not match the selected profile.`);
    }
    return assessment;
  });
  const hardGates = evaluateHardGates(parsed.hardGateSignals);
  const caps = evaluateScoreCaps({
    profile: parsed.profile,
    currentValidation: parsed.currentValidation,
    capSignals: parsed.capSignals,
    hardGateSignals: parsed.hardGateSignals,
  }).sort((left, right) => left.maxPercent - right.maxPercent || left.id.localeCompare(right.id));
  const assessedWeightBps = criteria.reduce((sum, criterion) =>
    sum + (criterion.state === "unknown" || criterion.state === "not-applicable"
      ? 0
      : weightFor(profile, criterion.criterion)), 0);
  const uncappedLowerPermille = weightedPermille(criteria, weights, "lowerPermille", 10_000);
  const uncappedUpperPermille = weightedPermille(criteria, weights, "upperPermille", 10_000);
  const maximumPermille = (caps[0]?.maxPercent ?? 100) * 10;
  const lowerPermille = Math.min(uncappedLowerPermille, maximumPermille);
  const upperPermille = Math.min(uncappedUpperPermille, maximumPermille);
  const percent = divideRoundHalfUp(lowerPermille, 10);
  const blocked = hardGates.some((gate) => gate.effect === "block" || gate.effect === "quarantine");
  const quarantined = hardGates.some((gate) => gate.effect === "quarantine");
  const provenance = criteria.find((criterion) => criterion.criterion === "P");
  const trust = criteria.find((criterion) => criterion.criterion === "T");
  const autonomousDurableAction = parsed.requestedAction === "durable-write"
    && percent >= 80
    && !blocked
    && (provenance?.lowerPermille ?? 0) >= 750
    && (trust?.lowerPermille ?? 0) >= 750
    && parsed.currentValidation
    && parsed.explicitlyAuthorized;

  return SufficiencyV2ReportSchema.parse({
    method: SCORING_V2_METHOD,
    schemaVersion: SCORING_V2_SCHEMA_VERSION,
    phase: parsed.phase,
    validatedReduction: true,
    authority: "derived-non-authoritative-without-sealed-envelope",
    envelopeHash: parsed.envelopeHash,
    profile: parsed.profile,
    profileSelection: parsed.profileSelection,
    profileVersion: PROFILE_SPEC_VERSION,
    profileHash: scoringProfileHash(parsed.profile),
    target: parsed.target,
    featureSnapshot: parsed.featureSnapshot,
    featureSnapshotHash: parsed.featureSnapshotHash,
    representation: parsed.representation,
    representationHash: hashScoringSpec(parsed.representation),
    validation: parsed.validation,
    rubric: parsed.rubric,
    rubricVersion: parsed.rubricVersion,
    rubricHash: parsed.rubricHash,
    scoringSpecVersion: SCORING_SPEC_VERSION,
    scoringSpecHash: SCORING_SPEC_HASH,
    lineage: parsed.lineage,
    criteria,
    groups: groupedSubscores(criteria, weights),
    uncappedComposite: {
      lowerPermille: uncappedLowerPermille,
      upperPermille: uncappedUpperPermille,
      percent: divideRoundHalfUp(uncappedLowerPermille, 10),
      assessedWeightBps,
    },
    composite: { lowerPermille, upperPermille, percent, assessedWeightBps },
    caps,
    hardGates,
    hardGateSignals: parsed.hardGateSignals,
    capSignals: parsed.capSignals,
    verdict: verdictFor(percent),
    effectivePercent: blocked ? null : percent,
    effectiveVerdict: quarantined ? "quarantined" : blocked ? "blocked" : verdictFor(percent),
    requestedAction: parsed.requestedAction,
    currentValidation: parsed.currentValidation,
    explicitlyAuthorized: parsed.explicitlyAuthorized,
    autonomousDurableAction,
    provenance: parsed.provenance,
    uncertainty: "A deterministic evidence-sufficiency score, not probability, correctness, model confidence, model quality, or approval.",
  });
}
