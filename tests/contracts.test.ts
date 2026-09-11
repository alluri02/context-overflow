import assert from "node:assert/strict";
import test from "node:test";
import {
  ArtifactOutputSchema,
  ArtifactSchema,
  ContextPackageSchema,
  ContextReceiptSchema,
  EvaluationResultSchema,
  EvidenceSpanSchema,
  IntentSchema,
  ReadinessSchema,
  RetrievalEntrySchema,
  TransformationRecordSchema,
  countTokens,
  evidenceIdFor,
  hashText,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import { sampleArtifact, sampleEvidence, sampleTokenChange } from "./helpers.ts";

const source = sampleArtifact();
const first = sampleEvidence(source, 0, 5);
const second = sampleEvidence(source, 6, 11);
const retrieval = RetrievalEntrySchema.parse({
  handle: `blob:${first.hash}`,
  hash: first.hash,
  byteLength: 5,
  sources: [
    { artifactId: source.id, range: first.range },
    { artifactId: source.id, range: second.range },
  ],
  evidenceIds: [first.id, second.id],
});
const transformation = TransformationRecordSchema.parse({
  id: "transformation-1",
  operation: "collapse-repetition",
  occurrenceCount: 2,
  affectedRanges: retrieval.sources,
  tokenChange: sampleTokenChange(source.content, "Error\n"),
  retrievalHandle: retrieval.handle,
  reason: "Synthetic contract example; no reducer or retrieval store is running.",
});
const contextPackage = ContextPackageSchema.parse({
  schemaVersion: 1,
  id: "package-1",
  preparedText: "Error\n",
  evidenceManifest: [first, second],
  retrievalIndex: [retrieval],
  transformations: [transformation],
  warnings: [],
  readiness: { status: "unvalidated", reasons: ["Contract example only; integrity validation is not implemented."] },
});

test("artifacts round-trip exact source content and explicit unknown metadata", () => {
  for (const content of ["", "\r\n", "\ufeff\u{1f600}\u00e9e\u0301\r\n"]) {
    const artifact = sampleArtifact(content);
    assert.deepEqual(ArtifactSchema.parse(JSON.parse(JSON.stringify(artifact))), artifact);
    assert.equal(artifact.timestamp, null);
    assert.equal(artifact.content, content);
  }
  assert.equal(ArtifactSchema.safeParse({ ...source, timestamp: "2026-09-10T15:20:00+05:30" }).success, true);
});

test("artifacts reject missing, unknown, malformed, or internally inconsistent data", () => {
  for (const input of [
    { ...source, id: "bad id" },
    { ...source, id: "a".repeat(129) },
    { ...source, type: "invented" },
    { ...source, timestamp: undefined },
    { ...source, timestamp: "2026-09-10T15:20:00" },
    { ...source, timestamp: "not-a-time" },
    { ...source, encoding: "utf-16" },
    { ...source, content: "\ud800" },
    { ...source, content: 7 },
    { ...source, byteLength: source.byteLength + 1 },
    { ...source, hash: hashText("different") },
    { ...source, metadata: { notJson: undefined } },
    { ...source, unexpected: true },
  ]) {
    assert.equal(ArtifactSchema.safeParse(input).success, false);
  }
});

test("evidence contracts validate hashes, ranges, confidence, reasons, and occurrence IDs", () => {
  assert.deepEqual(EvidenceSpanSchema.parse(first), first);
  for (const input of [
    { ...first, id: second.id },
    { ...first, artifactId: "bad id" },
    { ...first, hash: hashText("Other") },
    { ...first, content: "" },
    { ...first, content: "\ud800" },
    { ...first, confidence: 1.1 },
    { ...first, protectionReason: "   " },
    { ...first, category: "unrecognized" },
    { ...first, range: { utf16: { start: 0, end: 4 }, utf8: first.range.utf8 } },
    { ...first, range: { utf16: { start: -1, end: 5 }, utf8: first.range.utf8 } },
    { ...first, range: { utf16: { start: 5, end: 0 }, utf8: first.range.utf8 } },
    { ...first, range: { utf16: first.range.utf16, utf8: { start: 0, end: 4 } } },
  ]) {
    assert.equal(EvidenceSpanSchema.safeParse(input).success, false);
  }
});

test("retrieval entries retain all source occurrences and reject paths or mismatched hashes", () => {
  assert.equal(retrieval.sources.length, 2);
  assert.equal(RetrievalEntrySchema.safeParse({ ...retrieval, handle: "..\\private.txt" }).success, false);
  assert.equal(RetrievalEntrySchema.safeParse({ ...retrieval, hash: hashText("Other") }).success, false);
  assert.equal(RetrievalEntrySchema.safeParse({ ...retrieval, byteLength: 4 }).success, false);
  assert.equal(RetrievalEntrySchema.safeParse({ ...retrieval, sources: [] }).success, false);
});

test("transformation operation variants require ranges, retrieval, reasons, and accurate token deltas", () => {
  assert.deepEqual(TransformationRecordSchema.parse(transformation), transformation);
  assert.ok(transformation.operation === "collapse-repetition");
  const { occurrenceCount: _count, ...common } = transformation;
  for (const operation of ["fold-success", "reduce-boilerplate", "restore"]) {
    assert.equal(TransformationRecordSchema.safeParse({ ...common, operation }).success, true);
  }
  for (const input of [
    { ...transformation, occurrenceCount: 1 },
    { ...transformation, operation: "summarize-evidence" },
    { ...transformation, affectedRanges: [] },
    { ...transformation, retrievalHandle: undefined },
    { ...transformation, reason: "" },
    { ...transformation, tokenChange: { ...transformation.tokenChange, delta: 99 } },
  ]) {
    assert.equal(TransformationRecordSchema.safeParse(input).success, false);
  }
});

test("package contracts round-trip declarations but reject duplicate and dangling identities", () => {
  assert.deepEqual(ContextPackageSchema.parse(JSON.parse(JSON.stringify(contextPackage))), contextPackage);
  const missingEvidenceId = evidenceIdFor("missing-source", first.range, first.category);
  for (const input of [
    { ...contextPackage, evidenceManifest: [first, first] },
    { ...contextPackage, retrievalIndex: [retrieval, retrieval] },
    { ...contextPackage, transformations: [transformation, transformation] },
    { ...contextPackage, retrievalIndex: [] },
    { ...contextPackage, retrievalIndex: [{ ...retrieval, evidenceIds: [missingEvidenceId] }] },
    { ...contextPackage, schemaVersion: 2 },
    { ...contextPackage, readiness: { status: "ready" }, warnings: [{
      code: "integrity-failure", severity: "error", message: "Synthetic failure.", sources: [],
    }] },
  ]) {
    assert.equal(ContextPackageSchema.safeParse(input).success, false);
  }
});

test("readiness requires explicit states and reasons, and intent contracts enumerate five intents", () => {
  for (const status of ["unvalidated", "needs-evidence", "blocked"]) {
    assert.equal(ReadinessSchema.safeParse({ status, reasons: ["Required explanation."] }).success, true);
    assert.equal(ReadinessSchema.safeParse({ status, reasons: [] }).success, false);
  }
  assert.equal(ReadinessSchema.safeParse({ status: "ready" }).success, true);
  assert.equal(ReadinessSchema.safeParse({}).success, false);
  for (const intent of ["diagnose", "explain", "summarize", "review", "implement"]) {
    assert.equal(IntentSchema.parse(intent), intent);
  }
  assert.equal(IntentSchema.safeParse("auto-fix").success, false);
});

test("receipt contracts represent preserved, reduced, omitted, contradictory, and missing information", () => {
  const receipt = {
    schemaVersion: 1,
    packageId: contextPackage.id,
    summary: "Synthetic receipt schema example, not a generated or approved package.",
    items: [
      { kind: "preserved", description: "Evidence reference.", evidenceIds: [first.id] },
      { kind: "reduced", description: "Transformation reference.", transformationId: transformation.id },
      { kind: "omitted", description: "Retrieval reference.", retrievalHandle: retrieval.handle },
      { kind: "contradictory", description: "Conflict-reference shape only.", evidenceIds: [first.id, second.id] },
      { kind: "missing", description: "Missing evidence description.", requestedEvidence: "Full compiler output." },
    ],
    tokenChange: transformation.tokenChange,
    warnings: contextPackage.warnings,
    readiness: contextPackage.readiness,
  };
  assert.deepEqual(ContextReceiptSchema.parse(receipt), receipt);
  assert.equal(ContextReceiptSchema.safeParse({
    ...receipt, items: [{ kind: "omitted", description: "Missing handle." }],
  }).success, false);
  assert.equal(ContextReceiptSchema.safeParse({ ...receipt, approved: true }).success, false);
});

test("evaluation contracts distinguish paired measured/recorded data from unavailable results", () => {
  const common = {
    schemaVersion: 1,
    caseId: "contract-fixture",
    question: "Synthetic schema example; no model is called.",
    model: { provider: "test-only", name: "test-only", settings: { temperature: 0 } },
    repeatCount: 1,
  };
  const run = {
    contextTokens: countTokens(source.content, utf8EstimateTokenizer),
    latencyMs: 0,
    modelUsage: { status: "unavailable", reason: "No model call; contract test only." },
    rubric: {
      rootCauseCorrect: false,
      evidenceRecall: 0,
      provenanceCoverage: 0,
      integrityPassed: false,
      omissionsRetrievable: false,
      notes: "Synthetic contract shape; these are not evaluation results.",
    },
  };
  const completed = {
    ...common, status: "completed", measuredAt: "2026-09-10T00:00:00Z", baseline: [run], prepared: [run],
  };
  assert.deepEqual(EvaluationResultSchema.parse(completed), completed);
  assert.equal(EvaluationResultSchema.safeParse({
    ...common, status: "recorded", recordedAt: "2026-09-10T00:00:00Z",
    recordingSource: "Synthetic contract test.", baseline: [run], prepared: [run],
  }).success, true);
  assert.equal(EvaluationResultSchema.safeParse({
    ...common, status: "unavailable", reason: "Runner is not implemented.",
  }).success, true);
  for (const input of [
    { ...common, status: "unavailable" },
    { ...common, status: "unavailable", reason: "No model.", baseline: [run] },
    { ...completed, repeatCount: 2 },
    { ...completed, prepared: [] },
    { ...completed, prepared: [{ ...run, latencyMs: -1 }] },
    { ...completed, prepared: [{ ...run, rubric: { ...run.rubric, evidenceRecall: 1.1 } }] },
    { ...completed, prepared: [{ ...run, modelUsage: { status: "measured", inputTokens: -1, outputTokens: 0 } }] },
    { ...completed, prepared: [{ ...run, contextTokens: {
      ...run.contextTokens, tokenizer: { ...run.contextTokens.tokenizer, version: "2" },
    } }] },
  ]) {
    assert.equal(EvaluationResultSchema.safeParse(input).success, false);
  }
});

test("the CLI output envelope has an explicit schema version and validated artifact/count", () => {
  const output = { schemaVersion: 1, artifact: source, tokenCount: countTokens(source.content, utf8EstimateTokenizer) };
  assert.deepEqual(ArtifactOutputSchema.parse(output), output);
  assert.equal(ArtifactOutputSchema.safeParse({ ...output, schemaVersion: undefined }).success, false);
  assert.equal(ArtifactOutputSchema.safeParse({ ...output, tokenCount: { count: 3 } }).success, false);
});
