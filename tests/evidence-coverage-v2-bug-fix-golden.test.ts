import assert from "node:assert/strict";
import test from "node:test";
import {
  parameterResults,
  prepareGoldenCoverage,
} from "./evidence-coverage-v2-golden-helpers.ts";

test("bug-fix fixture scores exactly 70 and blocks without a primary-source resolver", async (context) => {
  const report = await prepareGoldenCoverage(context, "unit-test-noise");

  assert.deepEqual(parameterResults(report), {
    task_intent: { status: "satisfied", earnedPoints: 5 },
    observed_failure: { status: "satisfied", earnedPoints: 10 },
    failure_locus: { status: "satisfied", earnedPoints: 10 },
    // The fixture supplies total.ts and total.test.ts, the project files its failing stack names.
    causal_chain: { status: "satisfied", earnedPoints: 20 },
    evidence_completeness: { status: "satisfied", earnedPoints: 8 },
    evidence_consistency: { status: "satisfied", earnedPoints: 5 },
    run_relevance: { status: "satisfied", earnedPoints: 5 },
    event_sequence: { status: "satisfied", earnedPoints: 7 },
    primary_failure_point_resolution: { status: "absent", earnedPoints: 0 },
  });
  assert.equal(report.coverage, 70);
  assert.equal(report.verdict, "insufficient");
  assert.equal(report.action, "block");
  assert.equal(report.proposedExitCode, 2);
});
