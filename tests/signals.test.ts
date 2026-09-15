import assert from "node:assert/strict";
import test from "node:test";
import { deriveDeveloperSignals, scoreSufficiency } from "@context-overflow/core";

const input = {
  sufficiency: scoreSufficiency({ intent: "diagnose", intentStatus: "explicit", integrity: "validated", readiness: { status: "ready" }, sources: [], evidence: [] }), evidence: [], warnings: [], transformations: [],
  readiness: { status: "ready" as const }, sourceCount: 1,
};

test("CQ-07 is not applicable without a review binding", () => {
  const signal = deriveDeveloperSignals(input).signals.find((item) => item.id === "CQ-07");
  assert.deepEqual(signal, { id: "CQ-07", label: "Freshness snapshot", status: "not-applicable", finding: "No review binding was supplied for this standalone preparation." });
});

test("CQ-07 is present only after the binding is checked", () => {
  const signal = deriveDeveloperSignals({ ...input, hasCurrentBinding: true }).signals.find((item) => item.id === "CQ-07");
  assert.equal(signal?.status, "present");
  assert.match(signal?.finding ?? "", /checked/);
});

test("CQ-07 reports stale bindings as absent", () => {
  const signal = deriveDeveloperSignals({ ...input, hasCurrentBinding: false }).signals.find((item) => item.id === "CQ-07");
  assert.equal(signal?.status, "absent");
});