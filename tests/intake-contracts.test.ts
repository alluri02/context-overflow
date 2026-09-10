import assert from "node:assert/strict";
import test from "node:test";
import {
  ArtifactClassificationSchema,
  INTAKE_LIMITS,
  IngestedSourceSchema,
  IntakeOutputSchema,
  IntentClassificationSchema,
  countTokens,
  createArtifact,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import { classifyArtifact, classifyIntent } from "@context-overflow/classifiers";

function source(content = "Synthetic opaque payload.", id = "source-a") {
  const classification = classifyArtifact(content);
  return {
    artifact: createArtifact({ id, type: classification.type, name: "synthetic.txt", content, timestamp: null, metadata: { origin: "pasted-text" } }),
    classification,
    tokenCount: countTokens(content, utf8EstimateTokenizer),
  };
}

const item = source();
const output = { schemaVersion: 1, request: null, intent: classifyIntent(null), sources: [item] };

test("intake contracts round-trip ordered, exact-source results with explicit uncertainty", () => {
  const data = { ...output, sources: [source("TAP version 13\r\n", "tests"), item, source("\ufeff\u{1f600}\0\r\n", "unicode")] };
  assert.deepEqual(IntakeOutputSchema.parse(JSON.parse(JSON.stringify(data))), data);
  assert.equal(IntakeOutputSchema.safeParse({ ...output, intent: classifyIntent(null, "diagnose") }).success, true);
});

test("artifact classification contracts reject dishonest type/status and duplicate candidates/signals", () => {
  const recognized = classifyArtifact("TAP version 13\n");
  const mixed = classifyArtifact("TAP version 13\nTypeError: Synthetic failure\n");
  for (const input of [
    { ...recognized, status: "mixed" },
    { ...recognized, type: "source" },
    { ...recognized, candidates: [] },
    { ...recognized, candidates: [recognized.candidates[0], recognized.candidates[0]] },
    { ...recognized, candidates: [{ type: "test-output", signals: ["tap-header", "tap-header"] }] },
    { ...recognized, method: "model" },
    { ...recognized, reason: "" },
    { ...recognized, confidence: 1 },
    { ...mixed, type: "test-output" },
    { ...mixed, status: "unknown" },
  ]) {
    assert.equal(ArtifactClassificationSchema.safeParse(input).success, false);
  }
});

test("intent classification contracts enforce selected versus uncertain variants", () => {
  const inferred = classifyIntent("Explain this.");
  const unknown = classifyIntent(null);
  for (const input of [
    { ...inferred, method: "explicit-override" },
    { ...inferred, intent: null },
    { ...inferred, candidates: ["review"] },
    { ...inferred, candidates: ["explain", "explain"] },
    { ...inferred, status: "ambiguous" },
    { ...unknown, status: "ambiguous" },
    { ...unknown, intent: "diagnose" },
    { ...unknown, status: "explicit" },
    { ...unknown, approved: true },
  ]) {
    assert.equal(IntentClassificationSchema.safeParse(input).success, false);
  }
});

test("intake contracts reject duplicate identities, invalid envelopes, empty sources and absent request inference", () => {
  for (const input of [
    { ...output, schemaVersion: 2 },
    { ...output, sources: [] },
    { ...output, sources: [item, item] },
    { ...output, sources: [source("")] },
    { ...output, intent: classifyIntent("Explain this.") },
    { ...output, request: undefined },
    { ...output, request: "" },
    { ...output, request: "\ud800" },
    { ...output, request: "x".repeat(INTAKE_LIMITS.maxRequestBytes + 1) },
    { ...output, approved: true },
  ]) {
    assert.equal(IntakeOutputSchema.safeParse(input).success, false);
  }
  assert.equal(IngestedSourceSchema.safeParse({ ...item, classification: classifyArtifact("TAP version 13\n") }).success, false);
  assert.equal(IngestedSourceSchema.safeParse({ ...item, artifact: { ...item.artifact, hash: source("different").artifact.hash } }).success, false);
});

test("intake schemas enforce inclusive source, count and aggregate byte limits without weakening core artifacts", () => {
  const large = source("x".repeat(INTAKE_LIMITS.maxSourceBytes));
  const four = Array.from({ length: 4 }, (_, index) => ({ ...large, artifact: { ...large.artifact, id: `source-${index}` } }));
  assert.equal(IntakeOutputSchema.safeParse({ ...output, sources: four }).success, true);
  assert.equal(IntakeOutputSchema.safeParse({ ...output, sources: [...four, source("x", "over")] }).success, false);
  assert.equal(IngestedSourceSchema.safeParse(source("x".repeat(INTAKE_LIMITS.maxSourceBytes + 1))).success, false);
  const many = Array.from({ length: INTAKE_LIMITS.maxSources }, (_, index) => source("x", `source-${index}`));
  assert.equal(IntakeOutputSchema.safeParse({ ...output, sources: many }).success, true);
  assert.equal(IntakeOutputSchema.safeParse({ ...output, sources: [...many, source("x", "over")] }).success, false);
});
