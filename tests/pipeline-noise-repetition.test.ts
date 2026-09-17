import assert from "node:assert/strict";
import test from "node:test";
import {
  BinaryWorkflowClassificationSchema,
  CompressionMetadataSchema,
  createPipelineClassificationEnvelope,
  hashText,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";
import { prepareNoise } from "@context-overflow/reducer";
import { restoreOmission, retrieveContent } from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore } from "./reduction-helpers.ts";

function classification(intake: ReturnType<typeof intakeOf>) {
  const sources = intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash }));
  return {
    schemaVersion: 1 as const,
    classifierVersion: "workflow-rules-v1" as const,
    status: "classified" as const,
    workflow: "unit-test-failure" as const,
    task: { presence: "absent" as const, hash: null },
    taskHash: null,
    sourceBindings: sources,
    candidates: ["unit-test-failure" as const],
    reasonCodes: ["fixture"],
    citations: [{ kind: "task" as const, sourceId: null, range: null, reasonCode: "fixture" }],
    evidenceContract: {
      schemaVersion: 1 as const,
      workflow: "unit-test-failure" as const,
      requirements: [{
        requirementId: "failure",
        applicability: "always" as const,
        failureScope: "workflow" as const,
        sourceScope: "any-source" as const,
        description: "The captured failure",
      }],
    },
  };
}

function analysisFor(intake: ReturnType<typeof intakeOf>) {
  const binary = BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v2",
    label: "bug_fix",
    confidence: 0.8,
    decisionType: "score",
    ciScore: 1,
    bugFixScore: 2,
    matchedFeatures: [],
    ambiguous: false,
    reason: "Fixture",
    inputBinding: {
      taskHash: null,
      sourceBindings: intake.sources.map(({ artifact }) => ({ id: artifact.id, hash: artifact.hash })),
    },
  });
  return analyzeOriginalSources({
    intake,
    classification: createPipelineClassificationEnvelope(binary),
  });
}

test("Noise projects repetition, success and boilerplate from one canonical ledger", async () => {
  const content = [
    "PASS setup",
    "-----",
    ...Array.from({ length: 12 }, () => "INFO: heartbeat ok"),
    "FAIL expected marker",
    "ERROR: synthetic failure",
    "truncated output marker",
    "CONFLICT: expected one; received two",
  ].join("\n") + "\n";
  const intake = intakeOf([{ id: "log", content }], "diagnose");
  const store = new MemoryStore();
  const result = await prepareNoise({
    intake,
    classification: classification(intake),
    originalAnalysis: analysisFor(intake),
    evidenceContract: classification(intake).evidenceContract,
    store,
  });

  const applied = result.compression.operations;
  assert.ok(applied.length > 0);
  assert.deepEqual(
    applied.map(({ transformationId }) => transformationId),
    result.preparedContext.context.transformations.map(({ id }) => id),
  );
  assert.ok(applied.every(({ retrievalHandles, originalRanges }) => retrievalHandles.length > 0 && originalRanges.length > 0));
  assert.ok(result.compression.protectedEvidenceIds.length > 0);
  assert.equal(result.compression.tokenChange.delta, result.compression.tokenizer.after.count - result.compression.tokenizer.before.count);
  assert.equal(result.compression.outcome, "reduced");
  assert.equal(result.reducedTextHash, result.canonicalPreparationBinding.preparedTextHash);
  assert.equal(result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-01")?.outcome, "not-detected");
  assert.deepEqual(result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-01")?.reasonCodes, ["no-source-match"]);
  assert.equal(result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-02")?.outcome, "not-detected");
  assert.deepEqual(result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-02")?.reasonCodes, ["no-diagnostic-focused-operation"]);
  assert.equal(result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-04")?.outcome, "detected");
  assert.ok(result.preparedContext.context.preparedText.includes("FAIL expected marker"));
  assert.ok(result.preparedContext.context.preparedText.includes("CONFLICT: expected one; received two"));

  const omission = result.preparedContext.mappings.find((mapping) => mapping.kind === "omitted");
  assert.ok(omission);
  assert.deepEqual(await retrieveContent(store, result.canonicalPreparationBinding.caseHandle, { handle: omission.retrievalHandle }), Buffer.from(
    content.slice(omission.source.range.utf16.start, omission.source.range.utf16.end),
    "utf8",
  ));
  const restored = await restoreOmission(store, result.canonicalPreparationBinding.caseHandle, omission.transformationId);
  assert.ok(restored.document.context.preparedText.includes(content.slice(omission.source.range.utf16.start, omission.source.range.utf16.end)));
});

test("protected repeated occurrences remain unchanged and unsafe repetition is not applied", async () => {
  const content = "FAIL same\nFAIL same\nFAIL same\n";
  const intake = intakeOf([{ id: "log", content }], "diagnose");
  const result = await prepareNoise({
    intake,
    classification: classification(intake),
    originalAnalysis: analysisFor(intake),
    evidenceContract: classification(intake).evidenceContract,
    store: new MemoryStore(),
  });
  assert.equal(result.compression.operations.length, 0);
  assert.equal(result.compression.outcome, "unchanged");
  assert.ok(result.compression.reasons.includes("no-change"));
  assert.ok(result.compression.reasons.includes("unsafe"));
  assert.equal(result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-04")?.outcome, "not-applicable");
});

test("compression metadata retains signed expansion and explicit outcome vocabulary", () => {
  const parsed = CompressionMetadataSchema.parse({
    schemaVersion: 1,
    policy: { id: "reversible", version: "v1" },
    sources: [{ sourceId: "log", hash: hashText("source") }],
    task: { presence: "absent", hash: null },
    tokenizer: {
      before: { count: 2, tokenizer: { method: "estimate", name: "fixture", version: "1", modelFamily: "none", limitations: ["fixture"] } },
      after: { count: 3, tokenizer: { method: "estimate", name: "fixture", version: "1", modelFamily: "none", limitations: ["fixture"] } },
    },
    tokenChange: {
      before: { count: 2, tokenizer: { method: "estimate", name: "fixture", version: "1", modelFamily: "none", limitations: ["fixture"] } },
      after: { count: 3, tokenizer: { method: "estimate", name: "fixture", version: "1", modelFamily: "none", limitations: ["fixture"] } },
      delta: 1,
    },
    bytes: { before: 4, after: 6 },
    operations: [],
    protectedEvidenceIds: [],
    outcome: "expanded",
    reasons: ["expanded", "unprofitable"],
  });
  assert.equal(parsed.tokenChange.delta, 1);
  assert.equal(parsed.outcome, "expanded");
  assert.deepEqual(parsed.reasons, ["expanded", "unprofitable"]);
});
