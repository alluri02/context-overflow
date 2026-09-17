import assert from "node:assert/strict";
import test from "node:test";
import {
  parameterResults,
  prepareGoldenCoverage,
} from "./evidence-coverage-v2-golden-helpers.ts";

test("CI fixture scores exactly 92.5 and proceeds", async (context) => {
  const report = await prepareGoldenCoverage(context, "ci-noise-gap");

  assert.deepEqual(parameterResults(report), {
    task_intent: { status: "satisfied", earnedPoints: 5 },
    observed_failure: { status: "satisfied", earnedPoints: 20 },
    failure_locus: { status: "satisfied", earnedPoints: 15 },
    causal_chain: { status: "satisfied", earnedPoints: 30 },
    evidence_completeness: { status: "partial", earnedPoints: 5 },
    evidence_consistency: { status: "satisfied", earnedPoints: 5 },
    run_relevance: { status: "partial", earnedPoints: 2.5 },
    event_sequence: { status: "satisfied", earnedPoints: 10 },
  });
  assert.equal(report.coverage, 92.5);
  assert.equal(report.verdict, "sufficient");
  assert.equal(report.action, "proceed");
  assert.equal(report.proposedExitCode, 0);
});
