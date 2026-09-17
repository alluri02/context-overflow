import assert from "node:assert/strict";
import test from "node:test";
import { hashText } from "@context-overflow/core";
import {
  EvidenceCoverageRecordSchema,
  PARTIAL_EVIDENCE_WARNING,
  assertStoredEvidenceCoveragePermits,
  consumeApprovedReview,
  createEvidenceCoverageRecord,
  getEvidenceCoverageRecord,
  startPipelineReview,
} from "@context-overflow/review";
import { recordUserDecision } from "@context-overflow/review/interactive";
import {
  prepareGoldenPipeline,
} from "./evidence-coverage-v2-golden-helpers.ts";

test("pipeline assessment stays unchanged while review state binds an immutable v2 sidecar", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "ci-noise-gap");
  assert.equal(Object.hasOwn(prepared.assessment.body, "evidenceCoverageV2"), false);
  assert.equal(prepared.assessment.body.scoreSource, "legacy-sufficiency-v1");
  assert.equal(prepared.assessment.body.protection.implementation, "passthrough-v1");
  assert.equal(prepared.assessment.body.verification.implementation, "passthrough-v1");

  const review = await startPipelineReview(
    prepared.store,
    prepared.assessment,
  );
  assert.equal(review.state.schemaVersion, 3);
  assert.ok(review.state.schemaVersion === 3 && review.state.pipeline !== null);
  assert.ok(review.evidenceCoverage);
  const stored = await getEvidenceCoverageRecord(
    prepared.store,
    review.state.pipeline.evidenceCoverage.handle,
  );
  assert.deepEqual(stored, review.evidenceCoverage);
  assert.equal(stored.body.assessmentDigest, prepared.assessment.digest);
  assert.equal(stored.body.caseHandle, prepared.preparation.caseHandle);
  assert.equal(
    stored.body.preparedTextHash,
    hashText(prepared.preparation.document.context.preparedText),
  );
  assert.equal(stored.body.deliveryDigest, review.state.pipeline.evidenceCoverage.deliveryDigest);

  const forged = structuredClone(stored);
  forged.body.deliveryProjection.textHash = `sha256:${"9".repeat(64)}`;
  assert.equal(EvidenceCoverageRecordSchema.safeParse(forged).success, false);
});

test("insufficient Evidence Coverage cannot be approved or consumed", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "unit-test-noise");
  const review = await startPipelineReview(prepared.store, prepared.assessment);
  assert.equal(review.evidenceCoverage?.body.result.coverage, 57.5);
  assert.equal(review.evidenceCoverage?.body.gate.decision, "gather-more-evidence");
  assert.equal(review.evidenceCoverage?.body.deliveryProjection.status, "blocked");
  await assert.rejects(
    () => recordUserDecision(
      prepared.store,
      review.binding.anchorCaseHandle,
      review.binding,
      "approve",
    ),
    /Evidence Coverage is insufficient/,
  );
});

test("partial Evidence Coverage binds its warning into the exact delivered prompt", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "unit-test-noise");
  const source = prepared.preparation.root.intake.sources
    .find(({ artifact }) => artifact.id === "unit-implementation")?.artifact;
  assert.ok(source);
  const record = await createEvidenceCoverageRecord({
    store: prepared.store,
    assessment: prepared.assessment,
    preparation: prepared.preparation,
    ports: {
      primarySourceResolver: {
        id: "fixture-primary-source",
        version: "fixture-primary-source-v1",
        async resolve(input) {
          return {
            failureId: input.failureId,
            candidates: 1,
            sourcePath: source.name,
            symbol: "total",
            range: null,
            sourceHash: source.hash,
            revisionStatus: "compatible",
            readable: true,
            inspectable: true,
            resolutionComplete: true,
            diagnosticEvidenceIds: input.diagnosticEvidenceIds,
            authorizationScopeDigest: hashText("fixture-authorized-scope"),
          };
        },
      },
      dependencyResolver: {
        id: "fixture-dependencies",
        version: "fixture-dependencies-v1",
        async resolve() {
          return {
            availability: "partial",
            relevantDependencies: ["total.test.ts"],
            resolvedDependencies: [],
            missingNoncriticalDependencies: [],
            missingCriticalDependencies: [],
            authorizationScopeDigest: hashText("fixture-authorized-scope"),
          };
        },
      },
    },
  });
  assert.equal(record.body.result.coverage, 81.5);
  assert.equal(record.body.result.verdict, "partial");
  assert.equal(record.body.gate.enforcement, "caution");
  assert.equal(record.body.deliveryProjection.status, "sendable");
  assert.ok(record.body.deliveryProjection.text?.startsWith(PARTIAL_EVIDENCE_WARNING));
  assert.match(record.body.deliveryProjection.text ?? "", /Do not infer unsupported facts/);
  assert.match(record.body.deliveryProjection.text ?? "", /Do not modify unrelated files/);
  assert.equal(
    record.body.deliveryProjection.textHash,
    hashText(record.body.deliveryProjection.text ?? ""),
  );
});

test("v2 pipeline review bindings cannot authorize current work without a sidecar", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "ci-noise-gap");
  const review = await startPipelineReview(prepared.store, prepared.assessment);
  assert.ok(review.state.schemaVersion === 3 && review.state.pipeline !== null);
  const { evidenceCoverage: _evidenceCoverage, ...legacyPipeline } = review.state.pipeline;
  const legacyState = {
    ...review.state,
    schemaVersion: 2 as const,
    pipeline: legacyPipeline,
  };
  await assert.rejects(
    () => assertStoredEvidenceCoveragePermits(
      prepared.store,
      legacyState,
      "not-approved",
    ),
    /Re-prepare through the current pipeline/,
  );
});

test("sufficient coverage approval consumes the sidecar-bound delivery", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "ci-noise-gap");
  const pending = await startPipelineReview(prepared.store, prepared.assessment);
  const approved = await recordUserDecision(
    prepared.store,
    pending.binding.anchorCaseHandle,
    pending.binding,
    "approve",
  );
  assert.ok(approved.state.decision);
  const consumed = await consumeApprovedReview(
    prepared.store,
    approved.binding.anchorCaseHandle,
    approved.binding,
    approved.state.decision.id,
  );
  assert.equal(consumed.preparedText, approved.evidenceCoverage?.body.deliveryProjection.text);
  assert.equal(consumed.deliveryDigest, approved.evidenceCoverage?.body.deliveryDigest);
});
