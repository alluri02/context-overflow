import assert from "node:assert/strict";
import test from "node:test";
import { assessCompleteness, extractEvidence } from "@context-overflow/evidence";
import { intakeOf } from "./evidence-helpers.ts";

test("completeness binds source hashes and reports explicit truncation", () => {
  const ledger = extractEvidence(intakeOf([{ id: "trace", content: "TypeError: failed\n... 4 more frames\n" }]));
  const report = assessCompleteness(ledger);
  assert.equal(report.method, "cq03-completeness-v1");
  assert.equal(report.status, "truncated");
  assert.equal(report.sources[0]?.sourceHash, ledger.intake.sources[0]?.artifact.hash);
  assert.ok(report.sources[0]?.missingBlocks.includes("explicit truncation marker"));
});

test("completeness does not claim a plain source is a complete diagnostic capture", () => {
  const report = assessCompleteness(extractEvidence(intakeOf([{ id: "plain", content: "just notes" }])));
  assert.equal(report.status, "unknown");
  assert.equal(report.sources[0]?.expectedFailureCount, null);
});