import assert from "node:assert/strict";
import test from "node:test";
import {
  getPipelineAssessment,
  inspectReceipt,
  loadReview,
  readStoredReview,
  assertPipelineIntegrity,
} from "@context-overflow/review";
import { hashText } from "@context-overflow/core";
import { ingest } from "@context-overflow/intake";
import { preparePipelineReview } from "../apps/plugin/dist/pipeline-composition.js";
import { MemoryReviewStore } from "./review-helpers.ts";

async function intake() {
  return ingest({
    request: "Diagnose the failed CI build.",
    sources: [{
      kind: "text",
      id: "build-log",
      content: [
        "Test Files 1 failed",
        "FAIL app.test.ts",
        "Error: expected one",
        "    at run (C:\\workspace\\app.ts:7:3)",
        "Command: npm test",
      ].join("\n"),
    }],
  });

  test("failed or placeholder pipeline integrity is non-overridable", async () => {
    const store = new MemoryReviewStore();
    const review = await preparePipelineReview({
      store,
      intake: await intake(),
      options: {
        projectionFactory: ({ optimization }) => {
          const text = optimization.noise.preparedContext.context.preparedText;
          return {
            kind: "manual",
            policyVersion: "test-projection-v1",
            text,
            textHash: hashText(text),
          };
        },
      },
    });
    assert.doesNotThrow(() => assertPipelineIntegrity(review, "not-approved"));
    const failed = structuredClone(review);
    assert.ok(failed.pipeline?.body.verification.implementation === "evidence-integrity-v1");
    if (failed.pipeline?.body.verification.implementation !== "evidence-integrity-v1") {
      throw new Error("Expected real pipeline verification.");
    }
    failed.pipeline.body.verification.decision = "failed";
    failed.pipeline.body.verification.verificationScore = 0;
    failed.pipeline.body.verification.failures = ["Synthetic integrity failure."];
    failed.pipeline.body.verification.measurements.protectedEvidenceRecall = 0;
    assert.throws(
      () => assertPipelineIntegrity(failed, "not-approved"),
      /integrity verification failed/,
    );
    const historical = structuredClone(review);
    assert.ok(historical.pipeline);
    historical.pipeline.body.verification = {
      implementation: "passthrough-v1",
      status: "not-implemented",
      decision: "not-evaluated",
      verificationScore: null,
      input: {
        implementation: "passthrough-v1",
        status: "not-implemented",
        input: historical.pipeline.body.optimization,
      },
    };
    assert.throws(
      () => assertPipelineIntegrity(historical, "not-approved"),
      /predates real evidence-integrity verification/,
    );
  });
}

test("the plugin composition root publishes one durable binary pipeline review", async () => {
  const store = new MemoryReviewStore();
  const result = await preparePipelineReview({
    store,
    intake: await intake(),
    options: {
      projectionFactory: ({ optimization }) => ({
        kind: "manual",
        policyVersion: "test-projection-v1",
        text: optimization.noise.preparedContext.context.preparedText,
        textHash: hashText(optimization.noise.preparedContext.context.preparedText),
      }),
    },
  });

  assert.equal(result.state.schemaVersion, 2);
  assert.equal(result.state.status, "pending");
  assert.equal("pipeline" in result.binding, true);
  if (!("pipeline" in result.binding)) throw new Error("Expected pipeline binding.");
  assert.equal(result.binding.schemaVersion, 2);
  const assessment = await getPipelineAssessment(store, result.binding.pipeline.assessment.handle);
  assert.equal(assessment.digest, result.binding.pipeline.assessment.digest);
  assert.equal(assessment.body.classificationEnvelope?.binary.classifierVersion, "binary-workflow-rules-v2");
  assert.equal(assessment.body.protection.status, "protected");
  assert.equal(assessment.body.verification.decision, "passed");
  assert.equal(assessment.body.scoreSource, "evidence-coverage-v2");
  assert.equal(assessment.body.evidenceCoverageV2?.status, "available");
  assert.equal(assessment.body.legacyScore.method, "evidence-sufficiency-v1");
  assert.equal(assessment.body.projection.textHash, result.binding.pipeline.projection.digest);

  const reopened = await loadReview(store, result.binding.anchorCaseHandle, result.binding);
  const receipt = await inspectReceipt(store, result.binding.anchorCaseHandle);
  assert.deepEqual(reopened.pipeline, assessment);
  assert.deepEqual(receipt.pipeline?.projection, assessment.body.projection);
  assert.deepEqual(receipt.workflow, {
    label: assessment.body.classificationEnvelope?.binary.label,
    confidence: assessment.body.classificationEnvelope?.binary.confidence,
    ambiguous: assessment.body.classificationEnvelope?.binary.ambiguous,
    reason: assessment.body.classificationEnvelope?.binary.reason,
  });
});

test("assessment persistence failure leaves no current successful review", async () => {
  const store = new MemoryReviewStore();
  const capturedIntake = await intake();
  const originalPutBlob = store.putBlob.bind(store);
  store.putBlob = async (bytes) => {
    const text = Buffer.from(bytes).toString("utf8");
    if (text.includes('"body"') && text.includes('"digest"')) {
      throw new Error("synthetic assessment persistence failure");
    }
    return originalPutBlob(bytes);
  };

  await assert.rejects(
    () => preparePipelineReview({
      store,
      intake: capturedIntake,
      options: {
        projectionFactory: () => ({
          kind: "manual",
          policyVersion: "test-projection-v1",
          text: "not published",
          textHash: hashText("not published"),
        }),
      },
    }),
    /assessment persistence failure/,
  );
  assert.equal(await readStoredReview(store), null);
});
