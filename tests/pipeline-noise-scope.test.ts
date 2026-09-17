import assert from "node:assert/strict";
import test from "node:test";
import {
  BinaryWorkflowClassificationSchema,
  createPipelineClassificationEnvelope,
  createSourceIndex,
  hashText,
  sourceRangeFor,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";
import { prepareNoise, restoreOmission, retrieveContent } from "@context-overflow/reducer";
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

function selectedScope(content: string) {
  const start = content.indexOf("ERROR selected failure");
  const end = start + "ERROR selected failure\n".length;
  const range = sourceRangeFor(content, start, end);
  return {
    kind: "explicit-source-range" as const,
    ranges: [{ artifactId: "log", range, expectedHash: hashText(content.slice(start, end)), role: "selected" as const }],
  };
}

test("CQ-05 is not-applicable without explicit scope, regardless of source size", async () => {
  const content = "payload\n".repeat(10_000);
  const intake = intakeOf([{ id: "log", content }], "review");
  const result = await prepareNoise({
    intake,
    classification: classification(intake),
    originalAnalysis: analysisFor(intake),
    evidenceContract: classification(intake).evidenceContract,
    store: new MemoryStore(),
  });
  const cq05 = result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-05");
  assert.equal(cq05?.outcome, "not-applicable");
  assert.deepEqual(cq05?.reasonCodes, ["no-explicit-scope"]);
  assert.equal(result.compression.operations.some(({ cq }) => cq === "CQ-05"), false);
  assert.match(result.preparedContext.context.preparedText, /payload\n/);
});

test("explicit supported scope creates CQ-05 ledger operations and restores exact bytes", async () => {
  const content = "INFO before\n".repeat(80) + "ERROR selected failure\n" + "INFO after\n".repeat(80);
  const intake = intakeOf([{ id: "log", content }], "diagnose");
  const store = new MemoryStore();
  const scope = selectedScope(content);
  const result = await prepareNoise({
    intake,
    classification: classification(intake),
    originalAnalysis: analysisFor(intake),
    evidenceContract: classification(intake).evidenceContract,
    scope,
    store,
  });
  const cq05 = result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-05");
  assert.equal(cq05?.outcome, "detected");
  assert.ok(cq05?.appliedTransformationIds.length);
  assert.deepEqual(cq05?.appliedTransformationIds, result.compression.operations
    .filter(({ cq }) => cq === "CQ-05").map(({ transformationId }) => transformationId));
  assert.equal(result.compression.operations.some(({ cq }) => cq === "CQ-04"), false);
  assert.match(result.preparedContext.context.preparedText, /ERROR selected failure/);
  const omission = result.preparedContext.mappings.find((mapping) => mapping.kind === "omitted");
  assert.ok(omission);
  assert.equal(result.compression.operations.find(({ transformationId }) => transformationId === omission.transformationId)?.cq, "CQ-05");
  assert.deepEqual(await retrieveContent(store, result.canonicalPreparationBinding.caseHandle, { handle: omission.retrievalHandle }), Buffer.from(
    content.slice(omission.source.range.utf16.start, omission.source.range.utf16.end),
    "utf8",
  ));
  const restored = await restoreOmission(store, result.canonicalPreparationBinding.caseHandle, omission.transformationId);
  assert.equal(restored.root.schemaVersion, 4);
  assert.ok(restored.root.schemaVersion === 4 && restored.root.scope);
  assert.deepEqual(restored.root.scope, scope);
  assert.equal(restored.document.context.transformations.some(({ operation }) => operation === "scope-omission"), true);
  assert.equal(restored.document.context.transformations.length, result.preparedContext.context.transformations.length - 1);
  assert.equal(restored.document.context.preparedText.includes(content.slice(omission.source.range.utf16.start, omission.source.range.utf16.end)), true);
});

test("malformed or ambiguous v4 scopes fail before the store receives writes", async () => {
  const content = "before\nERROR selected failure\nafter\n";
  const intake = intakeOf([{ id: "log", content }], "diagnose");
  const base = selectedScope(content);
  const selected = base.ranges[0]!;
  const invalidScopes = [
    { ...base, ranges: [{ ...selected, range: sourceRangeFor(content, 0, content.length), expectedHash: hashText("wrong") }] },
    { ...base, ranges: [selected, selected] },
    { ...base, ranges: [{ ...selected, range: { ...selected.range, utf8: { start: 0, end: 1 } } }] },
    { ...base, ranges: [{ ...selected, artifactId: "missing" }] },
  ];
  for (const scope of invalidScopes) {
    const store = new MemoryStore();
    await assert.rejects(() => prepareNoise({
      intake,
      classification: classification(intake),
      originalAnalysis: analysisFor(intake),
      evidenceContract: classification(intake).evidenceContract,
      scope,
      store,
    }), /scope|range|source|overlap|hash/i);
    assert.equal(store.blobs.size, 0);
    assert.equal(store.packages.size, 0);
  }
});

test("scope endpoints use the exact indexed byte range", () => {
  const content = "before\n😀 selected\n";
  const index = createSourceIndex(content);
  assert.deepEqual(index.rangeFor(0, content.length), sourceRangeFor(content, 0, content.length));
  assert.throws(() => sourceRangeFor(content, 8, 9), /surrogate/i);
});
