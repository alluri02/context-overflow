import assert from "node:assert/strict";
import test from "node:test";
import {
  caseFileReplayPrompt,
  exportCaseFile,
  verifyCaseFile,
} from "@context-overflow/casefile";
import { startPipelineReview } from "@context-overflow/review";
import { prepareGoldenPipeline } from "./evidence-coverage-v2-golden-helpers.ts";

test("pipeline case files retain all main fields and add the v2 score sidecar", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "ci-noise-gap");
  await startPipelineReview(prepared.store, prepared.assessment);
  const file = await exportCaseFile(prepared.store, prepared.preparation.caseHandle, {
    producedAt: "2026-09-18T00:00:00.000Z",
  });
  assert.equal(file.schemaVersion, 2);
  if (file.schemaVersion !== 2) throw new Error("Expected pipeline case-file v2.");

  assert.equal(file.evidenceCoverageV2?.coverage, 95);
  assert.equal(file.pipeline.legacyScore.method, "evidence-sufficiency-v1");
  assert.equal(file.pipeline.verification.source, "verification-placeholder-v1");
  assert.equal(file.preparedTextHash, prepared.assessment.body.projection.textHash);

  assert.equal(verifyCaseFile(file).file.bodyDigest, file.bodyDigest);
  const replay = caseFileReplayPrompt(file);
  assert.match(replay, /Pipeline assessment/);
  assert.match(replay, /Legacy score:/);
});
