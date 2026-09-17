import assert from "node:assert/strict";
import test from "node:test";
import {
  EvidenceCoverageFactProviderRegistry,
  createEvidenceCoverageFactProviderRegistry,
} from "@context-overflow/review";

const PARAMETER_IDS = [
  "task_intent",
  "observed_failure",
  "failure_locus",
  "causal_chain",
  "evidence_completeness",
  "evidence_consistency",
  "run_relevance",
  "event_sequence",
  "primary_failure_point_resolution",
  "dependency_context_coverage",
] as const;

test("review owns one deterministic provider for every Evidence Coverage parameter", () => {
  const registry = createEvidenceCoverageFactProviderRegistry();
  assert.deepEqual(
    PARAMETER_IDS.map((id) => registry.provider(id).id),
    PARAMETER_IDS,
  );
  assert.throws(
    () => registry.provider("missing-provider"),
    /Missing evidence fact provider/,
  );
});

test("fact provider registry rejects duplicate providers", () => {
  const provider = {
    id: "task_intent",
    derive: () => ({}),
  } as const;
  const registry = new EvidenceCoverageFactProviderRegistry().register(provider);
  assert.throws(() => registry.register(provider), /Duplicate evidence fact provider/);
});
