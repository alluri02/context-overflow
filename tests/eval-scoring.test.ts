import assert from "node:assert/strict";
import test from "node:test";
import { aggregateAttempts, unavailableUsage } from "@context-overflow/eval";
import type { Attempt } from "@context-overflow/eval";
import { bundledFixtures } from "../packages/eval/dist/fixtures.js";
import { prepareFixture } from "../packages/eval/dist/gates.js";
import { scoreAnswer } from "../packages/eval/dist/scoring.js";
import { MemoryStore } from "./reduction-helpers.ts";

const correct = {
  status: "diagnosed", cause: "value-mismatch",
  citations: [{ sourceId: "tests", quote: "delimiter mismatch: expected '.'; actual ','", occurrence: 1 }],
  missingEvidence: [],
};

test("v1 behavior freeze: model-answer quality remains a separate eight-point rubric", async () => {
  const source = bundledFixtures().find((fixture) => fixture.id === "unit-mismatch");
  assert.ok(source);
  const fixture = await prepareFixture(source, new MemoryStore());
  const result = scoreAnswer(JSON.stringify(correct), fixture, "prepared");
  assert.equal(result.reason, null);
  assert.equal(result.score?.total, 8);
  assert.equal(result.score?.maximum, 8);
  assert.equal("percent" in (result.score ?? {}), false);
  assert.equal("verdict" in (result.score ?? {}), false);
});

test("explicit rubric scores supported single assertions, not mentions, negation, contradictory guesses or duplicated JSON keys", async () => {
  const source = bundledFixtures().find((fixture) => fixture.id === "unit-mismatch");
  assert.ok(source);
  const fixture = await prepareFixture(source, new MemoryStore());
  const full = scoreAnswer(JSON.stringify(correct), fixture, "prepared");
  assert.equal(full.score?.rootCauseCorrect, true);
  assert.equal(full.score?.total, 8);
  for (const answer of [
    "This is not value-mismatch.",
    JSON.stringify({ ...correct, cause: "not value-mismatch" }),
    JSON.stringify({ ...correct, cause: ["value-mismatch", "missing-module"] }),
    JSON.stringify({ ...correct, alternative: "missing-module" }),
    '{"status":"diagnosed","cause":"missing-module","cause":"value-mismatch","citations":[],"missingEvidence":[]}',
    '{"status":"diagnosed","cause":"missing-module","ca\\u0075se":"value-mismatch","citations":[],"missingEvidence":[]}',
  ]) {
    const result = scoreAnswer(answer, fixture, "prepared");
    assert.equal(result.score, null);
    assert.ok(result.reason);
  }
  for (const answer of [
    { ...correct, cause: "missing-module" },
    { ...correct, citations: [{ sourceId: "tests", quote: "a fact never observed", occurrence: 1 }] },
    { ...correct, citations: [{ sourceId: "other", quote: correct.citations[0]?.quote, occurrence: 1 }] },
    { ...correct, citations: [] },
    { ...correct, missingEvidence: ["missing-diagnostics"] },
  ]) {
    const result = scoreAnswer(JSON.stringify(answer), fixture, "prepared");
    assert.equal(result.score?.rootCauseCorrect, false);
    assert.ok((result.score?.total ?? 8) < 8);
  }
});

test("citation validation is exact per source occurrence and never rewards guessed omitted bytes", async () => {
  const source = bundledFixtures().find((fixture) => fixture.id === "runtime-uninitialized");
  assert.ok(source);
  const fixture = await prepareFixture(source, new MemoryStore());
  const answer = {
    status: "diagnosed", cause: "missing-initialization",
    citations: [{ sourceId: "runtime", quote: "Cannot read properties of undefined (reading 'region')", occurrence: 25 }],
    missingEvidence: [],
  };
  assert.equal(scoreAnswer(JSON.stringify(answer), fixture, "original").score?.invalidCitations, 0);
  assert.equal(scoreAnswer(JSON.stringify(answer), fixture, "prepared").score?.invalidCitations, 1);
});

test("failed/skipped/unscored denominators cannot fabricate no-regression; simulations never become measured quality", async () => {
  const source = bundledFixtures().find((fixture) => fixture.id === "unit-mismatch");
  assert.ok(source);
  const fixture = await prepareFixture(source, new MemoryStore());
  const score = scoreAnswer(JSON.stringify(correct), fixture, "original").score;
  assert.ok(score);
  function attempt(side: Attempt["side"], pair = 1): Attempt {
    return {
      order: (pair - 1) * 2 + (side === "original" ? 1 : 2), pair, repetition: 1, fixtureId: source!.id, side,
      payloadHash: fixture.report[side].hash, configuredModel: "simulated-test-model", effectiveModel: "simulated-test-model",
      outcome: "succeeded", origin: "this-invocation", reason: null, countedAgainstCap: true, promptRequested: true,
      endToEndMs: 1, providerInferenceMs: null, usage: unavailableUsage("Test only; no model invoked."),
      response: null, score, scoreUnavailableReason: null,
    };
  }
  const original = attempt("original");
  const prepared = attempt("prepared");
  const complete = [original, prepared];
  assert.equal(aggregateAttempts(complete, "simulated-test", 1).noRegression, "simulated-only");
  assert.equal(aggregateAttempts(complete, "simulated-test", 1).measuredRootCause, null);
  // Aggregation logic only: these handcrafted inputs are not recordings/live runs.
  assert.equal(aggregateAttempts(complete, "live", 1).noRegression, "observed");
  const unscored = { ...prepared, score: null, scoreUnavailableReason: "Invalid response." };
  const incomplete = aggregateAttempts([original, unscored], "live", 1);
  assert.equal(incomplete.plannedAttempts, 2);
  assert.equal(incomplete.scoredResponses, 1);
  assert.equal(incomplete.unscoredSuccessfulResponses, 1);
  assert.equal(incomplete.noRegression, "unavailable");
  const regressed = { ...prepared, score: { ...score, rootCauseCorrect: false, total: 4 } };
  const failed = { ...attempt("original", 2), outcome: "failed" as const, score: null };
  const skipped = { ...attempt("prepared", 2), outcome: "skipped" as const, score: null, countedAgainstCap: false };
  const aggregate = aggregateAttempts([original, regressed, failed, skipped], "live", 2);
  assert.equal(aggregate.noRegression, "regression");
  assert.equal(aggregate.regressions, 1);
  assert.equal(aggregate.scoredPairs, 1);
  assert.equal(aggregate.plannedPairs, 2);
  assert.equal(aggregate.failed, 1);
  assert.equal(aggregate.skipped, 1);
});
