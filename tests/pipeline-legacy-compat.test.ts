import assert from "node:assert/strict";
import test from "node:test";
import { createPipelinePreparationRoot, createPreparationRoot, caseHandleFor, prepareContext } from "@context-overflow/reducer";
import { PreparationRootSchema } from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";
import {
  PipelineReviewBindingSchema,
  ReviewBindingSchema,
  ReviewStateSchema,
  addEvidenceReview,
  reprepareReview,
  restoreReview,
  startReview,
} from "@context-overflow/review";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryReviewStore } from "./review-helpers.ts";

function classification(intake: ReturnType<typeof intakeOf>, workflow: "unit-test-failure" | "ci-failure") {
  const sources = intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash }));
  const evidenceContract = {
    schemaVersion: 1 as const,
    workflow,
    requirements: [{
      requirementId: "failure",
      applicability: "always" as const,
      failureScope: "workflow" as const,
      sourceScope: "any-source" as const,
      description: "The captured failure",
    }],
  };
  return {
    schemaVersion: 1 as const,
    classifierVersion: "workflow-rules-v1" as const,
    status: "classified" as const,
    workflow,
    task: { presence: "absent" as const, hash: null },
    taskHash: null,
    sourceBindings: sources,
    candidates: [workflow],
    reasonCodes: ["fixture"],
    citations: [{ kind: "task" as const, sourceId: null, range: null, reasonCode: "fixture" }],
    evidenceContract,
  };
}

test("legacy root dispatch remains v1 while explicit v4 policy changes identity", () => {
  const intake = intakeOf([{ id: "log", content: "FAIL one\n" }], "diagnose");
  const legacy = createPreparationRoot(intake);
  const v4a = createPipelinePreparationRoot(intake, classification(intake, "unit-test-failure"));
  const v4b = createPipelinePreparationRoot(intake, classification(intake, "ci-failure"));
  const binaryClassification = { ...classification(intake, "unit-test-failure"), classifierVersion: "binary-workflow-rules-v1" as const };
  const v4Binary = createPipelinePreparationRoot(intake, binaryClassification);
  assert.equal(legacy.schemaVersion, 1);
  assert.equal(PreparationRootSchema.parse(legacy).schemaVersion, 1);
  assert.equal(v4a.schemaVersion, 4);
  assert.notEqual(caseHandleFor(v4a), caseHandleFor(v4b));
  assert.equal(v4a.policy.reductionPolicy.version, "v1");
  assert.equal(v4a.policy.classifierVersion, "workflow-rules-v1");
  assert.equal(v4Binary.policy.classifierVersion, "binary-workflow-rules-v1");
});

test("outcome declaration preservation is opt-in for legacy extraction and enabled for v4", () => {
  const content = [
    "worker progress 1",
    "run_id=worker-17",
    "overall result: passed",
    "worker progress 2",
    "overall result: failed",
  ].join("\n");
  const intake = intakeOf([{ id: "log", content }], "diagnose");
  const legacyEvidence = extractEvidence(intake);
  const pipelineEvidence = extractEvidence(intake, { preserveOutcomeDeclarations: true });
  assert.equal(legacyEvidence.evidence.some(({ content: value }) => value.includes("overall result: passed")), false);
  assert.equal(pipelineEvidence.evidence.some(({ content: value }) => value.includes("overall result: passed")), true);
  const legacyAgain = extractEvidence(intake);
  assert.deepEqual(legacyAgain, legacyEvidence);
});

test("legacy and v2 review envelopes remain readable while current pipeline metadata is v3", () => {
  const handle = "blob:sha256:" + "1".repeat(64);
  const subject = {
    packageDigest: "sha256:" + "2".repeat(64),
    payloadDigest: "sha256:" + "3".repeat(64),
    anchorPreparation: { revision: 1, digest: "sha256:" + "4".repeat(64) },
    casePreparation: { revision: 1, digest: "sha256:" + "5".repeat(64) },
  };
  const legacy = {
    anchorCaseHandle: handle, caseHandle: handle,
    generation: "00000000-0000-4000-8000-000000000001", revision: 1, ...subject,
  };
  assert.equal(ReviewBindingSchema.parse(legacy).revision, 1);
  const historicalPipeline = ReviewBindingSchema.parse({
    schemaVersion: 2, ...legacy,
    pipeline: {
      assessment: { handle, digest: "sha256:" + "6".repeat(64), schemaVersion: 1 },
      projection: { digest: "sha256:" + "7".repeat(64), schemaVersion: 1, kind: "manual" },
      task: null, sources: [], classification: { workflow: null, classifierVersion: "workflow-rules-v1" },
      policy: { classifierVersion: "workflow-rules-v1", analysisVersion: "analysis-v1", reductionPolicyVersion: "v1" },
    },
  });
  assert.ok("schemaVersion" in historicalPipeline);
  assert.equal(historicalPipeline.schemaVersion, 2);
  assert.equal(PipelineReviewBindingSchema.safeParse(historicalPipeline).success, false);
  const currentPipeline = PipelineReviewBindingSchema.parse({
    schemaVersion: 3,
    ...legacy,
    pipeline: {
      ...historicalPipeline.pipeline,
      evidenceCoverage: {
        handle,
        digest: "sha256:" + "8".repeat(64),
        schemaVersion: 2,
        deliveryDigest: "sha256:" + "9".repeat(64),
      },
    },
  });
  assert.equal(currentPipeline.schemaVersion, 3);
  assert.equal(ReviewStateSchema.safeParse({
    schemaVersion: 1, anchorCaseHandle: handle, caseHandle: handle, revision: 1,
    generation: legacy.generation, status: "pending", reason: "opened", subject, decision: null,
  }).success, true);
});

test("legacy review mutations remain v1 and do not migrate the case implicitly", async () => {
  const store = new MemoryReviewStore();
  const preparation = await prepareContext(
    intakeOf([{ id: "log", content: "ERROR synthetic failure\n".repeat(60) }], "diagnose"),
    store,
    { neighborLines: 0 },
  );
  let review = await startReview(store, preparation.caseHandle);
  review = await addEvidenceReview(store, preparation.caseHandle, review.binding, {
    id: "extra",
    name: "extra.log",
    content: "ERROR additional evidence\n",
  });
  assert.equal(review.state.schemaVersion, 1);
  assert.equal(review.preparation.root.schemaVersion, 1);
  assert.equal("pipeline" in review.binding, false);

  const omission = review.preparation.document.mappings.find((mapping) => mapping.kind === "omitted");
  assert.ok(omission);
  review = await restoreReview(store, preparation.caseHandle, review.binding, omission.transformationId);
  assert.equal(review.state.schemaVersion, 1);
  assert.equal(review.preparation.root.schemaVersion, 2);
  review = await reprepareReview(store, preparation.caseHandle, review.binding);
  assert.equal(review.state.schemaVersion, 1);
  assert.equal(review.preparation.root.schemaVersion, 2);
  assert.equal("pipeline" in review.binding, false);
});
