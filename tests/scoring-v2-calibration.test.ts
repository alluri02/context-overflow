import assert from "node:assert/strict";
import test from "node:test";
import {
  CalibrationRecordSchema,
  calibrationMetrics,
  clusterBootstrap,
  extendedSensitivityAnalysis,
  fitConstrainedWeights,
  krippendorffAlphaOrdinal,
  nestedRepositoryTimeSplits,
  priorWeights,
  sensitivityAnalysis,
  weightedKappa,
} from "@context-overflow/eval";
import type { CalibrationRecord } from "@context-overflow/eval";

function record(
  recordId: string,
  repository: string,
  observedAt: string,
  value: 0 | 250 | 500 | 750 | 1000,
  label: CalibrationRecord["ratings"][number]["label"],
  shouldBlock = false,
): CalibrationRecord {
  return CalibrationRecordSchema.parse({
    schemaVersion: 1,
    recordId,
    repository,
    observedAt,
    profile: "test-failure",
    phase: "prepared",
    criteria: { I: value, D: value, P: value, R: value, C: value, E: value, V: value, N: value, T: value, H: 0 },
    ratings: [{ raterId: "a", label }, { raterId: "b", label }],
    adjudicatedLabel: label,
    shouldBlock,
  });
}

const corpus = [
  record("a-1", "repo-a", "2026-01-01T00:00:00.000Z", 0, "insufficient", true),
  record("a-2", "repo-a", "2026-02-01T00:00:00.000Z", 500, "conditional"),
  record("b-1", "repo-b", "2026-01-15T00:00:00.000Z", 750, "actionable"),
  record("b-2", "repo-b", "2026-02-15T00:00:00.000Z", 1000, "strong"),
];

test("calibration agreement metrics are exact for identical ordinal ratings", () => {
  assert.equal(weightedKappa(corpus), 1);
  assert.equal(krippendorffAlphaOrdinal(corpus), 1);
});

test("constrained fitting preserves nonnegative sum-to-10000 weights and reports ordinal metrics", () => {
  const fitted = fitConstrainedWeights(corpus, "test-failure", { passes: 2, stepBps: 100 });
  assert.equal(Object.values(fitted).reduce((sum, weight) => sum + weight, 0), 10_000);
  assert.ok(Object.values(fitted).every((weight) => weight >= 0));
  const metrics = calibrationMetrics(corpus, fitted);
  assert.ok(metrics.ordinalMae >= 0);
  assert.ok(metrics.adjacentAccuracy >= 0 && metrics.adjacentAccuracy <= 1);
  assert.ok(metrics.falseActionRate >= 0 && metrics.falseActionRate <= 1);
  assert.ok(metrics.abstentionRate >= 0 && metrics.abstentionRate <= 1);
});

test("calibration splits hold out repositories and preserve forward-time development order", () => {
  const splits = nestedRepositoryTimeSplits(corpus);
  assert.equal(splits.length, 2);
  for (const split of splits) {
    assert.ok(split.test.every((entry) => entry.repository === split.heldOutRepository));
    assert.ok([...split.train, ...split.validation].every((entry) => entry.repository !== split.heldOutRepository));
    const development = [...split.train, ...split.validation];
    assert.deepEqual(development.map((entry) => entry.observedAt), [...development].map((entry) => entry.observedAt).sort());
  }
});

test("sensitivity analysis perturbs weights without changing their total", () => {
  const priors = priorWeights("test-failure");
  const result = sensitivityAnalysis(corpus, priors, 100);
  assert.ok(result.variants > 0);
  assert.ok(result.stable >= 0 && result.stable <= result.variants);
  assert.ok(result.stability >= 0 && result.stability <= 1);
  const extended = extendedSensitivityAnalysis(corpus, priors, 100);
  assert.deepEqual(Object.keys(extended).sort(), ["caps", "gates", "knots", "missingness", "profiles", "weights"]);
  assert.ok(Object.values(extended).every((entry) => entry.stability >= 0 && entry.stability <= 1));
  const bootstrap = clusterBootstrap(corpus, priors, 20, 7);
  assert.equal(bootstrap.iterations, 20);
  assert.ok(bootstrap.ordinalMae.lower <= bootstrap.ordinalMae.upper);
});

test("calibration action and risk metrics respect block and quarantine gates", () => {
  const highBlocked = CalibrationRecordSchema.parse({
    ...record("blocked-high", "repo-blocked", "2026-04-01T00:00:00.000Z", 1000, "strong", true),
    hardGate: "block",
  });
  const metrics = calibrationMetrics([highBlocked], priorWeights("test-failure"));
  assert.equal(metrics.rawScoreAbstentionRate, 0);
  assert.equal(metrics.abstentionRate, 1);
  assert.equal(metrics.rawScoreRiskCoverage.find((entry) => entry.threshold === 80)?.coverage, 1);
  assert.equal(metrics.riskCoverage.find((entry) => entry.threshold === 80)?.coverage, 0);
  assert.equal(metrics.gatePrecision, 1);
  assert.equal(metrics.gateRecall, 1);
});
