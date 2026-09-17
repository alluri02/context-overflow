import assert from "node:assert/strict";
import test from "node:test";
import { deriveMissingFacts, scoreSufficiency } from "@context-overflow/core";

test("missing facts convert absent named sources and evidence requirements into bounded read-only requests", () => {
  const report = scoreSufficiency({
    intent: "diagnose", intentStatus: "explicit", integrity: "validated", readiness: { status: "needs-evidence", reasons: ["missing source"] },
    sources: [{ id: "log", name: "run.log", content: "ERROR missing.ts:3" }], evidence: [],
  });
  const missing = deriveMissingFacts(report);
  assert.equal(missing.method, "cq06-missing-facts-v1");
  assert.ok(missing.facts.length > 0);
  assert.ok(missing.facts.every((fact) => ["retrieve-exact-source", "inspect-configured-metadata"].includes(fact.readOnlyRequest)));
  assert.deepEqual(missing.prohibitedActions, ["rerun-command", "invent-query", "dump-unbounded-context"]);
});

test("insufficient evidence produces missing facts", () => {
  const report = scoreSufficiency({
    intent: "diagnose", intentStatus: "explicit", integrity: "validated", readiness: { status: "ready" },
    sources: [{ id: "source", name: "source.ts", content: "ERROR: x\n at source.ts:1\nCommand: npm test\n" }], evidence: [],
  });
  const missing = deriveMissingFacts(report);
  assert.equal(missing.facts.length > 0, true);
});