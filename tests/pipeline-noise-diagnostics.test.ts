import assert from "node:assert/strict";
import test from "node:test";
import {
  BinaryWorkflowClassificationSchema,
  createPipelineClassificationEnvelope,
  hashText,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";
import { prepareNoise } from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore } from "./reduction-helpers.ts";

function classification(intake: ReturnType<typeof intakeOf>) {
  return createPipelineClassificationEnvelope(BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v2",
    label: "ci_failure",
    confidence: 0.9,
    decisionType: "score",
    ciScore: 3,
    bugFixScore: 1,
    matchedFeatures: [],
    ambiguous: false,
    reason: "Fixture",
    inputBinding: {
      taskHash: intake.request === null ? null : hashText(intake.request),
      sourceBindings: intake.sources.map(({ artifact }) => ({ id: artifact.id, hash: artifact.hash })),
    },
  }));
}

function workflowClassification(intake: ReturnType<typeof intakeOf>) {
  const sources = intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash }));
  const taskHash = intake.request === null ? null : hashText(intake.request);
  return {
    schemaVersion: 1 as const,
    classifierVersion: "workflow-rules-v1" as const,
    status: "classified" as const,
    workflow: "unit-test-failure" as const,
    task: taskHash === null
      ? { presence: "absent" as const, hash: null }
      : { presence: "present" as const, hash: taskHash },
    taskHash,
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

async function prepare(content: string | readonly { id: string; content: string }[], sourceId = "diagnostics") {
  const sources = typeof content === "string" ? [{ id: sourceId, content }] : content;
  const intake = intakeOf(sources, "diagnose");
  const classificationEnvelope = classification(intake);
  const originalAnalysis = analyzeOriginalSources({ intake, classification: classificationEnvelope });
  const workflow = workflowClassification(intake);
  const result = await prepareNoise({
    intake,
    classification: workflow,
    originalAnalysis,
    evidenceContract: workflow.evidenceContract,
    store: new MemoryStore(),
  });
  return { intake, originalAnalysis, result };
}

test("one complete short failure is valid without a profitable CQ-02 reduction", async () => {
  const { result } = await prepare([
    "FAIL rejects stale token",
    "AssertionError: token mismatch",
    "Expected: valid-token",
    "Received: actual-token",
    "    at tests/auth.test.ts:12:3",
  ].join("\n") + "\n");
  const cq02 = result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-02");
  assert.equal(cq02?.outcome, "not-detected");
  assert.deepEqual(cq02?.reasonCodes, ["no-diagnostic-focused-operation"]);
  assert.deepEqual(cq02?.appliedTransformationIds, []);
  assert.equal(result.compression.outcome, "unchanged");
});

test("two source-local failures retain identities, citations, assertions, frames and nested causes", async () => {
  const content = [
    "Tests 2 failed",
    "FAIL rejects stale token",
    "AssertionError: token mismatch",
    "Expected: valid-token",
    "Received: actual-token",
    "    at tests/auth.test.ts:12:3",
    "Caused by: java.io.IOException: token store unavailable",
    "FAIL rejects expired token",
    "Error: expired",
    "    at tests/auth.test.ts:20:3",
  ].join("\n") + "\n";
  const { originalAnalysis, result } = await prepare(content);
  const failures = originalAnalysis.projection?.diagnostics.sources[0]?.failures ?? [];
  assert.equal(failures.length, 2);
  assert.deepEqual(failures.map(({ failureId }) => failureId), ["failure:1", "failure:2"]);
  assert.deepEqual(failures[0]?.assertions, [{ expected: "valid-token", actual: "actual-token" }]);
  assert.deepEqual(failures[0]?.nestedCauses, [{ type: "java.io.IOException", message: "token store unavailable" }]);
  assert.ok(failures.every((failure) => failure.citations.every((citation) => citation.artifactId === "diagnostics")));
  assert.ok(failures.every((failure) => failure.frames.length > 0));
  assert.equal(originalAnalysis.projection?.diagnostics.sources[0]?.reportedFailureCount.unit, "failures");
  assert.equal(originalAnalysis.projection?.diagnostics.sources[0]?.reportedFailureCount.value, 2);

  const cq02 = result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-02");
  assert.equal(cq02?.outcome, "not-detected");
  assert.ok(cq02?.observedFactReferences.includes("failure:1"));
  assert.ok(cq02?.observedFactReferences.includes("failure:2"));
  assert.ok(failures.every((failure) => failure.evidenceIds.every((id) => cq02?.observedFactReferences.includes(id))));
  assert.equal(new Set(cq02?.observedFactReferences.filter((id) => /^failure:\d+$/.test(id))).size, 2);
  for (const excerpt of [
    "Expected: valid-token",
    "Received: actual-token",
    "tests/auth.test.ts:12:3",
    "java.io.IOException: token store unavailable",
    "Error: expired",
    "tests/auth.test.ts:20:3",
  ]) {
    assert.ok(result.preparedContext.context.preparedText.includes(excerpt), excerpt);
  }
});

test("CQ-02 does not claim an operation from protected spans or candidates", async () => {
  const { result } = await prepare("FAIL one\nExpected: one\nReceived: two\n");
  const cq02 = result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-02");
  assert.deepEqual(cq02?.appliedTransformationIds, []);
  assert.equal(cq02?.reasonCodes[0], "no-diagnostic-focused-operation");
  assert.deepEqual(result.compression.operations.map(({ transformationId }) => transformationId), result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-04")?.appliedTransformationIds);
  assert.equal(result.reducedTextHash, result.canonicalPreparationBinding.preparedTextHash);
});

test("CQ-02 does not credit unrelated success folding from another source", async () => {
  const { result } = await prepare([
    { id: "diagnostics", content: "FAIL one\nExpected: one\nReceived: two\n" },
    { id: "unrelated", content: Array.from({ length: 12 }, (_, index) => `PASS unrelated success ${index}\n`).join("") },
  ]);
  const cq02 = result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-02");
  const cq04 = result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-04");
  assert.equal(cq02?.outcome, "not-detected");
  assert.deepEqual(cq02?.appliedTransformationIds, []);
  assert.deepEqual(result.compression.operations.map(({ transformationId }) => transformationId), cq04?.appliedTransformationIds);
});
