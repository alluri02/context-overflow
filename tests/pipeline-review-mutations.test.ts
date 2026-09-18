import assert from "node:assert/strict";
import test from "node:test";
import { hashText, sourceRangeFor } from "@context-overflow/core";
import type { ContextPipelineProjectionContext } from "@context-overflow/review";
import { ingest } from "@context-overflow/intake";
import {
  addEvidenceReview,
  createPipelineReceiptSummary,
  getPipelineAssessment,
  loadReview,
  reprepareReview,
  restoreReview,
} from "@context-overflow/review";
import { preparePipelineReview } from "../apps/plugin/dist/pipeline-composition.js";
import { MemoryReviewStore } from "./review-helpers.ts";

function projectionFactory({ optimization }: ContextPipelineProjectionContext) {
  const text = optimization.noise.preparedContext.context.preparedText;
  return { kind: "manual" as const, policyVersion: "test-projection-v1", text, textHash: hashText(text) };
}

async function pipelineIntake(content: string, request = "Diagnose the failed CI build.") {
  return ingest({
    request,
    sources: [{ kind: "text", id: "build-log", content }],
  });
}

test("pipeline add-evidence publishes one new assessment and rejects the old binding", async () => {
  const store = new MemoryReviewStore();
  const initial = await preparePipelineReview({
    store,
    intake: await pipelineIntake("FAIL app.test.ts\nError: expected one\n"),
    options: { projectionFactory },
  });
  const oldBinding = initial.binding;
  const updated = await addEvidenceReview(store, initial.binding.anchorCaseHandle, oldBinding, {
    id: "extra",
    name: "extra.log",
    content: "ERROR unrelated exception\n",
  }, { projectionFactory });

  assert.equal(updated.state.schemaVersion, 3);
  assert.equal(updated.state.status, "pending");
  if (!("pipeline" in oldBinding) || !("pipeline" in updated.binding)) {
    throw new Error("Expected pipeline bindings.");
  }
  if (oldBinding.schemaVersion !== 3 || updated.binding.schemaVersion !== 3) {
    throw new Error("Expected v3 pipeline bindings.");
  }
  assert.notEqual(updated.binding.generation, oldBinding.generation);
  assert.notEqual(updated.binding.pipeline.assessment.digest, oldBinding.pipeline.assessment.digest);
  assert.notEqual(
    updated.binding.pipeline.evidenceCoverage.digest,
    oldBinding.pipeline.evidenceCoverage.digest,
  );
  assert.equal(updated.pipeline?.body.preparation.caseHandle, updated.preparation.caseHandle);
  assert.equal(updated.pipeline?.body.optimization.noise.canonicalPreparationBinding.caseHandle, updated.preparation.caseHandle);
  assert.equal(updated.pipeline?.body.optimization.noise.canonicalPreparationBinding.preparedTextHash, updated.binding.payloadDigest);
  assert.equal(updated.pipeline?.body.scoreSource, "legacy-sufficiency-v1");
  assert.ok(updated.evidenceCoverage);
  assert.equal(updated.evidenceCoverage.body.result.identity.caseHandle, updated.binding.caseHandle);
  assert.equal(updated.evidenceCoverage.body.result.identity.packageDigest, updated.binding.packageDigest);
  assert.equal(updated.evidenceCoverage.body.result.identity.payloadDigest, updated.binding.payloadDigest);
  assert.equal(
    updated.evidenceCoverage.body.result.identity.preparationRevision,
    updated.binding.casePreparation.revision,
  );
  assert.equal(
    updated.evidenceCoverage.body.result.identity.preparationDigest,
    updated.binding.casePreparation.digest,
  );
  assert.deepEqual(
    await getPipelineAssessment(store, updated.binding.pipeline.assessment.handle),
    updated.pipeline,
  );

  await assert.rejects(
    () => loadReview(store, initial.binding.anchorCaseHandle, oldBinding),
    (error: unknown) => error instanceof Error && /changed|stale/.test(error.message),
  );
});

test("restore-then-add preserves the restored range and recomputes the new generation", async () => {
  const store = new MemoryReviewStore();
  const content = [
    "ERROR synthetic failure",
    ...Array.from({ length: 80 }, () => "INFO heartbeat ok"),
    "exit code: 1",
  ].join("\n");
  let current = await preparePipelineReview({
    store,
    intake: await pipelineIntake(content),
    options: { projectionFactory },
  });
  const omission = current.preparation.document.mappings.find((mapping) => mapping.kind === "omitted");
  assert.ok(omission);
  const restoredRange = omission.source.range;
  const restoredSource = omission.source.artifactId;

  current = await restoreReview(
    store,
    current.binding.anchorCaseHandle,
    current.binding,
    omission.transformationId,
    { projectionFactory },
  );
  assert.equal(current.preparation.root.schemaVersion, 4);
  if (current.preparation.root.schemaVersion !== 4) throw new Error("Expected a pipeline root.");
  assert.equal(current.preparation.root.restorations?.length, 1);
  assert.equal(current.preparation.document.context.transformations.length, 0);

  const restoredBinding = current.binding;
  current = await addEvidenceReview(store, current.binding.anchorCaseHandle, restoredBinding, {
    id: "extra",
    name: "extra.log",
    content: "ERROR unrelated exception\n",
  }, { projectionFactory });
  assert.equal(current.preparation.root.schemaVersion, 4);
  if (current.preparation.root.schemaVersion !== 4) throw new Error("Expected a pipeline root.");
  assert.equal(current.preparation.root.restorations?.length, 1);
  assert.equal(current.preparation.document.context.transformations.length, 0);
  assert.ok(current.preparation.document.mappings.some((mapping) =>
    mapping.kind === "retained"
      && mapping.source.artifactId === restoredSource
      && mapping.source.range.utf16.start <= restoredRange.utf16.start
      && mapping.source.range.utf16.end >= restoredRange.utf16.end));
  if (!("pipeline" in current.binding) || current.binding.schemaVersion !== 3) {
    throw new Error("Expected a v3 pipeline binding.");
  }
  if (!("pipeline" in restoredBinding) || restoredBinding.schemaVersion !== 3) {
    throw new Error("Expected a v3 pipeline binding.");
  }
  assert.equal(current.pipeline?.body.projection.textHash, current.binding.pipeline.projection.digest);
  const receipt = createPipelineReceiptSummary(current);
  assert.equal(receipt.schemaVersion, 2);
  if (receipt.schemaVersion !== 2) throw new Error("Expected pipeline receipt v2.");
  assert.equal(current.evidenceCoverage?.body.result.reportDigest, receipt.gate.reportDigest);
  assert.notEqual(
    current.binding.pipeline.evidenceCoverage.digest,
    restoredBinding.pipeline.evidenceCoverage.digest,
  );
  assert.notEqual(current.binding.generation, restoredBinding.generation);

  const beforeReprepare = current;
  current = await reprepareReview(store, current.binding.anchorCaseHandle, current.binding, { projectionFactory });
  if (!("pipeline" in current.binding) || current.binding.schemaVersion !== 3
    || !("pipeline" in beforeReprepare.binding)
    || beforeReprepare.binding.schemaVersion !== 3) {
    throw new Error("Expected v3 pipeline bindings.");
  }
  assert.equal(current.binding.caseHandle, beforeReprepare.binding.caseHandle);
  assert.notEqual(current.binding.generation, beforeReprepare.binding.generation);
  assert.notEqual(
    current.binding.pipeline.evidenceCoverage.digest,
    beforeReprepare.binding.pipeline.evidenceCoverage.digest,
  );
  assert.equal(current.preparation.root.schemaVersion, 4);
  if (current.preparation.root.schemaVersion !== 4) throw new Error("Expected a pipeline root.");
  assert.equal(current.preparation.root.restorations?.length, 1);
  assert.equal(current.preparation.document.context.transformations.length, 0);
});

test("pipeline mutations preserve explicit scope while adding a source", async () => {
  const store = new MemoryReviewStore();
  const content = "first\nselected\nlast\n";
  const scope = {
    kind: "explicit-source-range" as const,
    ranges: [{
      artifactId: "build-log",
      range: sourceRangeFor(content, 6, 15),
      expectedHash: hashText("selected\n"),
      role: "selected" as const,
    }],
  };
  let current = await preparePipelineReview({
    store,
    intake: await pipelineIntake(content, "Review this failure."),
    options: { scope, projectionFactory },
  });
  const beforeScope = current.preparation.root.schemaVersion === 4 ? current.preparation.root.scope : undefined;
  current = await addEvidenceReview(store, current.binding.anchorCaseHandle, current.binding, {
    id: "extra",
    name: "extra.log",
    content: "ERROR unrelated exception\n",
  }, { projectionFactory });
  assert.equal(current.preparation.root.schemaVersion, 4);
  if (current.preparation.root.schemaVersion !== 4) throw new Error("Expected a pipeline root.");
  assert.deepEqual(current.preparation.root.scope, beforeScope);
  assert.equal(current.preparation.root.intake.sources.length, 2);
});
