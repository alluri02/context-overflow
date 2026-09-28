import assert from "node:assert/strict";
import test from "node:test";
import { createEvidenceCoverageGateV2, hashText } from "@context-overflow/core";
import {
  EvidenceCoverageRecordSchema,
  PARTIAL_EVIDENCE_WARNING,
  assertStoredEvidenceCoveragePermits,
  createEvidenceCoverageRecord,
  evidenceCoverageGateFor,
  getEvidenceCoverageRecord,
  startPipelineReview,
} from "@context-overflow/review";
import { prepareGoldenPipeline } from "./evidence-coverage-v2-golden-helpers.ts";

test("pipeline assessment remains main-compatible while review state binds a v2 sidecar", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "ci-noise-gap");
  assert.equal(Object.hasOwn(prepared.assessment.body, "evidenceCoverageV2"), false);
  assert.equal(prepared.assessment.body.scoreSource, "legacy-sufficiency-v1");
  assert.equal(prepared.assessment.body.contextAssessment?.signals.every(({ outcome }) =>
    outcome !== undefined), true);

  const review = await startPipelineReview(prepared.store, prepared.assessment);
  assert.equal(review.state.schemaVersion, 2);
  assert.ok(review.state.pipeline?.evidenceCoverage);
  assert.ok(review.evidenceCoverage);
  const stored = await getEvidenceCoverageRecord(
    prepared.store,
    review.state.pipeline.evidenceCoverage.handle,
  );
  assert.deepEqual(stored, review.evidenceCoverage);
  assert.equal(stored.body.assessmentDigest, prepared.assessment.digest);
  assert.equal(stored.body.preparedTextHash, hashText(prepared.assessment.body.projection.text));
  assert.equal(stored.body.result.reportDigest, review.state.pipeline.evidenceCoverage.reportDigest);

  const forged = structuredClone(stored);
  forged.body.deliveryProjection.textHash = `sha256:${"9".repeat(64)}`;
  assert.equal(EvidenceCoverageRecordSchema.safeParse(forged).success, false);
});

test("action-specific gates preserve main read/write semantics", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "unit-test-noise");
  const review = await startPipelineReview(prepared.store, prepared.assessment);
  assert.ok(review.evidenceCoverage);
  const report = review.evidenceCoverage.body.result;
  assert.equal(report.verdict, "insufficient");

  const readGate = evidenceCoverageGateFor(review, "read");
  assert.deepEqual(readGate && {
    decision: readGate.decision,
    enforcement: readGate.enforcement,
    exitCode: readGate.exitCode,
  }, { decision: "proceed", enforcement: "advisory", exitCode: 0 });

  const writeGate = createEvidenceCoverageGateV2(report, "write");
  assert.deepEqual({
    decision: writeGate.decision,
    enforcement: writeGate.enforcement,
    exitCode: writeGate.exitCode,
  }, { decision: "gather-more-evidence", enforcement: "blocking", exitCode: 2 });
  await assert.rejects(
    () => assertStoredEvidenceCoveragePermits(prepared.store, review.state, "not-approved"),
    /insufficient/,
  );
});

test("partial delivery keeps the exact main projection and records warning separately", async (context) => {
  // Without the test file its stack names, the causal evidence stays partial.
  const prepared = await prepareGoldenPipeline(context, "unit-test-noise", { omitSourceIds: ["unit-test"] });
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
            exists: true,
            diagnosticEvidenceIds: input.diagnosticEvidenceIds,
            authorizationScopeDigest: hashText("fixture-authorized-scope"),
          };
        },
      },
    },
  });
  assert.equal(record.body.result.verdict, "partial");
  assert.equal(record.body.gate.requestedAction, "read");
  assert.equal(record.body.gate.enforcement, "advisory");
  assert.equal(record.body.deliveryProjection.text, prepared.assessment.body.projection.text);
  assert.equal(record.body.deliveryProjection.textHash, prepared.assessment.body.projection.textHash);
  assert.ok(record.body.deliveryProjection.warning?.startsWith(PARTIAL_EVIDENCE_WARNING));

  const writeGate = createEvidenceCoverageGateV2(record.body.result, "write");
  assert.equal(writeGate.decision, "proceed");
  assert.equal(writeGate.enforcement, "caution");
});

test("sufficient read delivery remains the exact main prepared projection", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "ci-noise-gap");
  const review = await startPipelineReview(prepared.store, prepared.assessment);
  assert.ok(review.evidenceCoverage);
  assert.equal(review.evidenceCoverage.body.result.verdict, "sufficient");
  assert.equal(review.evidenceCoverage.body.deliveryProjection.text, prepared.assessment.body.projection.text);
  assert.equal(review.evidenceCoverage.body.deliveryProjection.text, prepared.preparation.document.context.preparedText);
});
