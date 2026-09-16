import { z } from "zod";
import { CriterionIdSchema, ScoringProfileSchema, getScoringProfile } from "@context-overflow/core";
import type { CriterionId, ScoringProfile } from "@context-overflow/core";

export const OrdinalLabelSchema = z.enum(["insufficient", "triage-only", "conditional", "actionable", "strong"]);
export type OrdinalLabel = z.infer<typeof OrdinalLabelSchema>;

const CriterionValuesSchema = z.strictObject({
  I: z.number().int().min(0).max(1000),
  D: z.number().int().min(0).max(1000),
  P: z.number().int().min(0).max(1000),
  R: z.number().int().min(0).max(1000),
  C: z.number().int().min(0).max(1000),
  E: z.number().int().min(0).max(1000),
  V: z.number().int().min(0).max(1000),
  N: z.number().int().min(0).max(1000),
  T: z.number().int().min(0).max(1000),
  H: z.number().int().min(0).max(1000),
});

export const CalibrationRecordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  recordId: z.string().min(1).max(256),
  repository: z.string().min(1).max(256),
  observedAt: z.iso.datetime({ offset: true }),
  profile: ScoringProfileSchema,
  phase: z.literal("prepared"),
  criteria: CriterionValuesSchema,
  ratings: z.array(z.strictObject({
    raterId: z.string().min(1).max(128),
    label: OrdinalLabelSchema,
  })).min(2),
  adjudicatedLabel: OrdinalLabelSchema.nullable(),
  shouldBlock: z.boolean(),
  hardGate: z.enum(["none", "block", "quarantine"]).default("none"),
  capPercent: z.number().int().min(0).max(100).nullable().default(null),
});
export type CalibrationRecord = z.infer<typeof CalibrationRecordSchema>;

export type CriterionWeights = Record<CriterionId, number>;

const LABELS = OrdinalLabelSchema.options;
const CRITERIA = CriterionIdSchema.options;

function labelIndex(label: OrdinalLabel): number {
  return LABELS.indexOf(label);
}

function medianLabel(record: CalibrationRecord): OrdinalLabel {
  if (record.adjudicatedLabel !== null) return record.adjudicatedLabel;
  const ordered = record.ratings.map((rating) => labelIndex(rating.label)).sort((left, right) => left - right);
  return LABELS[ordered[Math.floor((ordered.length - 1) / 2)] ?? 0] ?? "insufficient";
}

function disagreement(left: number, right: number): number {
  return ((left - right) / (LABELS.length - 1)) ** 2;
}

export function weightedKappa(recordsInput: readonly CalibrationRecord[]): number | null {
  const records = recordsInput.map((record) => CalibrationRecordSchema.parse(record));
  const raters = [...new Set(records.flatMap((record) => record.ratings.map((rating) => rating.raterId)))].sort();
  const kappas: number[] = [];
  for (let leftIndex = 0; leftIndex < raters.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < raters.length; rightIndex += 1) {
      const left = raters[leftIndex];
      const right = raters[rightIndex];
      const pairs = records.flatMap((record) => {
        const leftRating = record.ratings.find((rating) => rating.raterId === left);
        const rightRating = record.ratings.find((rating) => rating.raterId === right);
        return leftRating === undefined || rightRating === undefined ? [] : [[
          labelIndex(leftRating.label),
          labelIndex(rightRating.label),
        ] as const];
      });
      if (pairs.length === 0) continue;
      const observed = pairs.reduce((sum, pair) => sum + disagreement(pair[0], pair[1]), 0) / pairs.length;
      const leftCounts = LABELS.map((_label, index) => pairs.filter((pair) => pair[0] === index).length);
      const rightCounts = LABELS.map((_label, index) => pairs.filter((pair) => pair[1] === index).length);
      let expected = 0;
      for (let leftLabel = 0; leftLabel < LABELS.length; leftLabel += 1) {
        for (let rightLabel = 0; rightLabel < LABELS.length; rightLabel += 1) {
          expected += (leftCounts[leftLabel] ?? 0) * (rightCounts[rightLabel] ?? 0)
            * disagreement(leftLabel, rightLabel) / (pairs.length ** 2);
        }
      }
      kappas.push(expected === 0 ? 1 : 1 - observed / expected);
    }
  }
  return kappas.length === 0 ? null : kappas.reduce((sum, value) => sum + value, 0) / kappas.length;
}

export function krippendorffAlphaOrdinal(recordsInput: readonly CalibrationRecord[]): number | null {
  const records = recordsInput.map((record) => CalibrationRecordSchema.parse(record));
  let observedTotal = 0;
  let observedPairs = 0;
  const all: number[] = [];
  for (const record of records) {
    const ratings = record.ratings.map((rating) => labelIndex(rating.label));
    all.push(...ratings);
    for (let left = 0; left < ratings.length; left += 1) {
      for (let right = left + 1; right < ratings.length; right += 1) {
        observedTotal += disagreement(ratings[left] ?? 0, ratings[right] ?? 0);
        observedPairs += 1;
      }
    }
  }
  if (observedPairs === 0 || all.length < 2) return null;
  let expectedTotal = 0;
  let expectedPairs = 0;
  for (let left = 0; left < all.length; left += 1) {
    for (let right = left + 1; right < all.length; right += 1) {
      expectedTotal += disagreement(all[left] ?? 0, all[right] ?? 0);
      expectedPairs += 1;
    }
  }
  const expected = expectedTotal / expectedPairs;
  return expected === 0 ? 1 : 1 - (observedTotal / observedPairs) / expected;
}

export function priorWeights(profile: ScoringProfile): CriterionWeights {
  return Object.fromEntries(getScoringProfile(profile).criteria.map((criterion) =>
    [criterion.criterion, criterion.weightBps])) as CriterionWeights;
}

export function predictPercent(record: CalibrationRecord, weights: CriterionWeights): number {
  const weighted = CRITERIA.reduce((sum, criterion) => sum + weights[criterion] * record.criteria[criterion], 0);
  const uncapped = Math.floor((Math.floor((weighted + 5000) / 10_000) + 5) / 10);
  return Math.min(uncapped, record.capPercent ?? 100);
}

export function labelForPercent(percent: number): OrdinalLabel {
  if (percent < 30) return "insufficient";
  if (percent < 50) return "triage-only";
  if (percent < 70) return "conditional";
  if (percent < 85) return "actionable";
  return "strong";
}

function objective(records: readonly CalibrationRecord[], weights: CriterionWeights, priors: CriterionWeights, shrinkage: number): number {
  const ordinalMae = records.reduce((sum, record) =>
    sum + Math.abs(labelIndex(labelForPercent(predictPercent(record, weights))) - labelIndex(medianLabel(record))), 0)
    / Math.max(1, records.length);
  const labelTargets = [15, 40, 60, 77, 92];
  const valueMae = records.reduce((sum, record) =>
    sum + Math.abs(predictPercent(record, weights) - (labelTargets[labelIndex(medianLabel(record))] ?? 0)), 0)
    / Math.max(1, records.length) / 100;
  const penalty = CRITERIA.reduce((sum, criterion) => sum + Math.abs(weights[criterion] - priors[criterion]), 0) / 10_000;
  return ordinalMae + valueMae + shrinkage * penalty;
}

export function fitConstrainedWeights(
  recordsInput: readonly CalibrationRecord[],
  profile: ScoringProfile,
  options: { stepBps?: number; passes?: number; shrinkage?: number } = {},
): CriterionWeights {
  const records = recordsInput.map((record) => CalibrationRecordSchema.parse(record))
    .filter((record) => record.profile === profile && record.adjudicatedLabel !== null);
  const priors = priorWeights(profile);
  const weights = { ...priors };
  const step = options.stepBps ?? 100;
  const passes = options.passes ?? 20;
  const shrinkage = options.shrinkage ?? 0.05;
  let best = objective(records, weights, priors, shrinkage);
  for (let pass = 0; pass < passes; pass += 1) {
    let improved = false;
    for (const donor of CRITERIA) {
      if (weights[donor] < step) continue;
      for (const receiver of CRITERIA) {
        if (receiver === donor) continue;
        weights[donor] -= step;
        weights[receiver] += step;
        const candidate = objective(records, weights, priors, shrinkage);
        if (candidate < best) {
          best = candidate;
          improved = true;
        } else {
          weights[donor] += step;
          weights[receiver] -= step;
        }
      }
    }
    if (!improved) break;
  }
  return weights;
}

export interface CalibrationMetrics {
  readonly ordinalMae: number;
  readonly adjacentAccuracy: number;
  readonly macroF1: number;
  readonly balancedAccuracy: number;
  readonly weightedKappa: number | null;
  readonly rankCorrelation: number | null;
  readonly rawScoreFalseActionRate: number;
  readonly rawScoreAbstentionRate: number;
  readonly rawScoreRiskCoverage: readonly { threshold: number; coverage: number; risk: number }[];
  readonly falseActionRate: number;
  readonly abstentionRate: number;
  readonly riskCoverage: readonly { threshold: number; coverage: number; risk: number }[];
  readonly gatePrecision: number | null;
  readonly gateRecall: number | null;
  readonly monotonicityViolations: number;
}

export function calibrationMetrics(recordsInput: readonly CalibrationRecord[], weights: CriterionWeights): CalibrationMetrics {
  const records = recordsInput.map((record) => CalibrationRecordSchema.parse(record));
  const actual = records.map((record) => labelIndex(medianLabel(record)));
  const predicted = records.map((record) => labelIndex(labelForPercent(predictPercent(record, weights))));
  const ordinalMae = actual.reduce((sum, value, index) => sum + Math.abs(value - (predicted[index] ?? 0)), 0) / Math.max(1, actual.length);
  const adjacentAccuracy = actual.filter((value, index) => Math.abs(value - (predicted[index] ?? 0)) <= 1).length / Math.max(1, actual.length);
  const recalls: number[] = [];
  const f1s: number[] = [];
  for (let label = 0; label < LABELS.length; label += 1) {
    const tp = actual.filter((value, index) => value === label && predicted[index] === label).length;
    const fn = actual.filter((value, index) => value === label && predicted[index] !== label).length;
    const fp = predicted.filter((value, index) => value === label && actual[index] !== label).length;
    if (tp + fn > 0) recalls.push(tp / (tp + fn));
    if (2 * tp + fp + fn > 0) f1s.push(2 * tp / (2 * tp + fp + fn));
  }
  const predictedScores = records.map((record) => predictPercent(record, weights));
  const rankCorrelation = actual.length < 2 ? null : spearman(actual, predictedScores);
  const rawAutonomous = predictedScores.map((score) => score >= 80);
  const gated = records.map((record) => record.hardGate === "block" || record.hardGate === "quarantine");
  const effectiveAutonomous = rawAutonomous.map((accepted, index) => accepted && !gated[index]);
  const rawUnsafeActions = rawAutonomous.filter((accepted, index) => accepted && (actual[index] ?? 0) < 3).length;
  const unsafeActions = effectiveAutonomous.filter((accepted, index) => accepted && (actual[index] ?? 0) < 3).length;
  const predictedBlocks = gated;
  const tpGate = predictedBlocks.filter((blocked, index) => blocked && records[index]?.shouldBlock).length;
  const fpGate = predictedBlocks.filter((blocked, index) => blocked && !records[index]?.shouldBlock).length;
  const fnGate = predictedBlocks.filter((blocked, index) => !blocked && records[index]?.shouldBlock).length;
  const riskCurve = (respectGates: boolean) => [30, 50, 70, 80, 85].map((threshold) => {
    const accepted = predictedScores.map((score, index) => ({ score, index }))
      .filter((entry) => entry.score >= threshold && (!respectGates || !gated[entry.index]));
    const errors = accepted.filter((entry) => Math.abs((predicted[entry.index] ?? 0) - (actual[entry.index] ?? 0)) > 1).length;
    return {
      threshold,
      coverage: accepted.length / Math.max(1, records.length),
      risk: errors / Math.max(1, accepted.length),
    };
  });
  const rawScoreRiskCoverage = riskCurve(false);
  const riskCoverage = riskCurve(true);
  let monotonicityViolations = 0;
  for (let left = 0; left < records.length; left += 1) {
    for (let right = 0; right < records.length; right += 1) {
      const lowerOrEqual = CRITERIA.every((criterion) =>
        (records[left]?.criteria[criterion] ?? 0) <= (records[right]?.criteria[criterion] ?? 0));
      if (lowerOrEqual && (predictedScores[left] ?? 0) > (predictedScores[right] ?? 0)) {
        monotonicityViolations += 1;
      }
    }
  }
  return {
    ordinalMae,
    adjacentAccuracy,
    macroF1: f1s.reduce((sum, value) => sum + value, 0) / Math.max(1, f1s.length),
    balancedAccuracy: recalls.reduce((sum, value) => sum + value, 0) / Math.max(1, recalls.length),
    weightedKappa: weightedKappa(records.map((record, index) => ({
      ...record,
      ratings: [
        { raterId: "adjudicated", label: medianLabel(record) },
        { raterId: "scorer", label: LABELS[predicted[index] ?? 0] ?? "insufficient" },
      ],
    }))),
    rankCorrelation,
    rawScoreFalseActionRate: rawUnsafeActions / Math.max(1, rawAutonomous.filter(Boolean).length),
    rawScoreAbstentionRate: rawAutonomous.filter((accepted) => !accepted).length / Math.max(1, records.length),
    rawScoreRiskCoverage,
    falseActionRate: unsafeActions / Math.max(1, effectiveAutonomous.filter(Boolean).length),
    abstentionRate: effectiveAutonomous.filter((accepted) => !accepted).length / Math.max(1, records.length),
    riskCoverage,
    gatePrecision: tpGate + fpGate === 0 ? null : tpGate / (tpGate + fpGate),
    gateRecall: tpGate + fnGate === 0 ? null : tpGate / (tpGate + fnGate),
    monotonicityViolations,
  };
}

function rank(values: readonly number[]): number[] {
  return values.map((value, index) => ({ value, index }))
    .sort((left, right) => left.value - right.value || left.index - right.index)
    .reduce((result, entry, position) => {
      result[entry.index] = position;
      return result;
    }, Array<number>(values.length));
}

function spearman(left: readonly number[], right: readonly number[]): number {
  const leftRanks = rank(left);
  const rightRanks = rank(right);
  const mean = (left.length - 1) / 2;
  const numerator = leftRanks.reduce((sum, value, index) =>
    sum + (value - mean) * ((rightRanks[index] ?? 0) - mean), 0);
  const leftScale = Math.sqrt(leftRanks.reduce((sum, value) => sum + (value - mean) ** 2, 0));
  const rightScale = Math.sqrt(rightRanks.reduce((sum, value) => sum + (value - mean) ** 2, 0));
  return leftScale === 0 || rightScale === 0 ? 0 : numerator / (leftScale * rightScale);
}

export interface CalibrationSplit {
  readonly heldOutRepository: string;
  readonly train: CalibrationRecord[];
  readonly validation: CalibrationRecord[];
  readonly test: CalibrationRecord[];
}

export function nestedRepositoryTimeSplits(recordsInput: readonly CalibrationRecord[]): CalibrationSplit[] {
  const records = recordsInput.map((record) => CalibrationRecordSchema.parse(record));
  const repositories = [...new Set(records.map((record) => record.repository))].sort();
  return repositories.map((heldOutRepository) => {
    const test = records.filter((record) => record.repository === heldOutRepository);
    const development = records.filter((record) => record.repository !== heldOutRepository)
      .sort((left, right) => left.observedAt < right.observedAt ? -1 : left.observedAt > right.observedAt ? 1 : 0);
    const boundary = Math.max(1, Math.floor(development.length * 0.8));
    return {
      heldOutRepository,
      train: development.slice(0, boundary),
      validation: development.slice(boundary),
      test,
    };
  });
}

export function sensitivityAnalysis(
  recordsInput: readonly CalibrationRecord[],
  weights: CriterionWeights,
  stepBps = 100,
): { variants: number; stable: number; stability: number } {
  const records = recordsInput.map((record) => CalibrationRecordSchema.parse(record));
  const baseline = records.map((record) => labelForPercent(predictPercent(record, weights)));
  let variants = 0;
  let stable = 0;
  for (const donor of CRITERIA) {
    if (weights[donor] < stepBps) continue;
    for (const receiver of CRITERIA) {
      if (receiver === donor) continue;
      const perturbed = { ...weights };
      perturbed[donor] -= stepBps;
      perturbed[receiver] += stepBps;
      variants += 1;
      if (records.every((record, index) =>
        labelForPercent(predictPercent(record, perturbed)) === baseline[index])) {
        stable += 1;
      }
    }
  }
  return { variants, stable, stability: variants === 0 ? 1 : stable / variants };
}

function verdictStability(baseline: readonly string[], variants: readonly (readonly string[])[]): {
  variants: number;
  stable: number;
  stability: number;
} {
  let comparisons = 0;
  let stable = 0;
  for (const variant of variants) {
    for (let index = 0; index < baseline.length; index += 1) {
      comparisons += 1;
      if (baseline[index] === variant[index]) stable += 1;
    }
  }
  return { variants: comparisons, stable, stability: comparisons === 0 ? 1 : stable / comparisons };
}

export function extendedSensitivityAnalysis(
  recordsInput: readonly CalibrationRecord[],
  weights: CriterionWeights,
  stepBps = 100,
): Record<"weights" | "knots" | "gates" | "caps" | "missingness" | "profiles", {
  variants: number;
  stable: number;
  stability: number;
}> {
  const records = recordsInput.map((record) => CalibrationRecordSchema.parse(record));
  const effective = (record: CalibrationRecord, selectedWeights: CriterionWeights): string =>
    record.hardGate === "none" ? labelForPercent(predictPercent(record, selectedWeights)) : record.hardGate;
  const baseline = records.map((record) => effective(record, weights));
  const weightResult = sensitivityAnalysis(records, weights, stepBps);
  const knotVariants = CRITERIA.flatMap((criterion) => [-250, 250].map((delta) =>
    records.map((record) => effective({
      ...record,
      criteria: {
        ...record.criteria,
        [criterion]: Math.max(0, Math.min(1000, record.criteria[criterion] + delta)),
      },
    }, weights))));
  const gateVariants = [
    records.map((record) => labelForPercent(predictPercent({ ...record, hardGate: "none" }, weights))),
    records.map((record) => effective({ ...record, hardGate: record.shouldBlock ? "block" : "none" }, weights)),
  ];
  const capVariants = [-5, 5].map((delta) => records.map((record) => effective({
    ...record,
    capPercent: record.capPercent === null ? null : Math.max(0, Math.min(100, record.capPercent + delta)),
  }, weights)));
  const missingVariants = CRITERIA.map((criterion) => records.map((record) => effective({
    ...record,
    criteria: { ...record.criteria, [criterion]: 0 },
  }, weights)));
  const profileVariants = ScoringProfileSchema.options.map((profile) => {
    const profileWeights = priorWeights(profile);
    return records.map((record) => effective(record, profileWeights));
  });
  return {
    weights: weightResult,
    knots: verdictStability(baseline, knotVariants),
    gates: verdictStability(baseline, gateVariants),
    caps: verdictStability(baseline, capVariants),
    missingness: verdictStability(baseline, missingVariants),
    profiles: verdictStability(baseline, profileVariants),
  };
}

export function clusterBootstrap(
  recordsInput: readonly CalibrationRecord[],
  weights: CriterionWeights,
  iterations = 200,
  seed = 2_026_091_6,
): {
  iterations: number;
  ordinalMae: { lower: number; median: number; upper: number };
  falseActionRate: { lower: number; median: number; upper: number };
} {
  const records = recordsInput.map((record) => CalibrationRecordSchema.parse(record));
  const repositories = [...new Set(records.map((record) => record.repository))].sort();
  if (repositories.length === 0 || iterations < 1 || !Number.isInteger(iterations)) {
    throw new Error("Cluster bootstrap requires records and a positive integer iteration count.");
  }
  let state = seed >>> 0;
  const random = (): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
  const maes: number[] = [];
  const falseActions: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const sampled: CalibrationRecord[] = [];
    for (let draw = 0; draw < repositories.length; draw += 1) {
      const repository = repositories[Math.floor(random() * repositories.length)];
      if (repository !== undefined) {
        sampled.push(...records.filter((record) => record.repository === repository));
      }
    }
    const metrics = calibrationMetrics(sampled, weights);
    maes.push(metrics.ordinalMae);
    falseActions.push(metrics.falseActionRate);
  }
  const interval = (values: number[]) => {
    const ordered = [...values].sort((left, right) => left - right);
    const at = (quantile: number) => ordered[Math.min(ordered.length - 1, Math.floor((ordered.length - 1) * quantile))] ?? 0;
    return { lower: at(0.025), median: at(0.5), upper: at(0.975) };
  };
  return { iterations, ordinalMae: interval(maes), falseActionRate: interval(falseActions) };
}
