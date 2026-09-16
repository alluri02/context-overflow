import { z } from "zod";
import { DescriptionSchema, HashSchema } from "../source.js";
import {
  CriterionAssessmentSchema,
  CriterionIdSchema,
  EvidenceProvenanceSchema,
  RequestedActionV2Schema,
  SCORING_V2_METHOD,
  SCORING_V2_SCHEMA_VERSION,
  ScoringPhaseSchema,
  ScoringProfileSchema,
  ScoringV2Error,
  SourceLineageSchema,
  SufficiencyV2ReportSchema,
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
  CapSignalsSchema,
  HardGateSignalsSchema,
  evaluateHardGates,
  evaluateScoreCaps,
} from "./gates.js";
import { PROFILE_SPEC_VERSION, getScoringProfile, scoringProfileHash, weightFor } from "./profiles.js";

export const SCORING_SPEC_VERSION = "developer-workflow-evidence-sufficiency-v2.0.0";

export const SCORING_SPEC = Object.freeze({
  version: SCORING_SPEC_VERSION,
  arithmetic: {
    criterionValuesPermille: [0, 250, 500, 750, 1000],
    profileWeightBasisPoints: 10_000,
    rounding: "round-half-up after weighted integer accumulation; displayed percent derives from conservative lower permille",
    unknownLowerPermille: 0,
    unknownUpperPermille: 1000,
    renormalizeKnownWeights: false,
  },
  verdicts: [
    { minimum: 0, maximum: 29, verdict: "insufficient" },
    { minimum: 30, maximum: 49, verdict: "triage-only" },
    { minimum: 50, maximum: 69, verdict: "conditional" },
    { minimum: 70, maximum: 84, verdict: "actionable" },
    { minimum: 85, maximum: 100, verdict: "strong" },
  ],
  autonomousDurableAction: {
    minimumPercent: 80,
    minimumProvenancePermille: 750,
    minimumTrustPermille: 750,
    requiresCurrentValidation: true,
    requiresExplicitAuthorization: true,
    disallowedGateEffects: ["block", "quarantine"],
  },
  groups: {
    "task-definition": ["I", "N", "H"],
    "evidence-closure": ["D", "R", "C", "E"],
    assurance: ["P", "V", "T"],
  },
  caps: {
    noObjectiveArtifact: 29,
    missingTargetIdentity: 49,
    noReproductionOrImmutableOccurrence: 49,
    materialTruncation: 59,
    missingCurrentValidation: 69,
    permissionExpansionWithoutAnalysis: 49,
    incompleteHandoff: 49,
    unresolvedDecisiveContradiction: 39,
  },
});

export const SCORING_SPEC_HASH = hashScoringSpec(SCORING_SPEC);

export const SufficiencyV2InputSchema = z.strictObject({
  phase: ScoringPhaseSchema,
  profile: ScoringProfileSchema,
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
    hardGates,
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
    profile: parsed.profile,
    profileVersion: PROFILE_SPEC_VERSION,
    profileHash: scoringProfileHash(parsed.profile),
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
