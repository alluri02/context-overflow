import assert from "node:assert/strict";
import test from "node:test";
import {
  caseFileReplayPrompt,
  exportCaseFile,
  verifyCaseFile,
} from "@context-overflow/casefile";
import { startPipelineReview } from "@context-overflow/review";
import { prepareGoldenPipeline } from "./evidence-coverage-v2-golden-helpers.ts";

test("case-file v3 carries v2 authority and Rohit facts without a public v1 score", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "ci-noise-gap");
  await startPipelineReview(prepared.store, prepared.assessment);
  const file = await exportCaseFile(prepared.store, prepared.preparation.caseHandle, {
    producedAt: "2026-09-18T00:00:00.000Z",
  });
  assert.equal(file.schemaVersion, 3);
  if (file.schemaVersion !== 3) throw new Error("Expected case-file v3.");

  assert.equal(file.evidenceCoverage.coverage, 92.5);
  assert.equal(file.gate.reportDigest, file.evidenceCoverage.reportDigest);
  assert.ok("schemaVersion" in file.binding && file.binding.schemaVersion === 3);
  if (!("schemaVersion" in file.binding) || file.binding.schemaVersion !== 3) {
    throw new Error("Expected v3 review binding.");
  }
  assert.equal(file.delivery.deliveryDigest, file.binding.pipeline.evidenceCoverage.deliveryDigest);
  assert.equal(file.pipeline.verification.source, "verification-placeholder-v1");
  const encoded = JSON.stringify(file);
  assert.equal(encoded.includes("legacyScore"), false);
  assert.equal(encoded.includes("legacySufficiency"), false);
  assert.equal(encoded.includes("\"sufficiency\""), false);

  assert.equal(verifyCaseFile(file).file.bodyDigest, file.bodyDigest);
  const replay = caseFileReplayPrompt(file);
  assert.match(replay, /Evidence Coverage v2: 92\.5% \(sufficient\)/);
  assert.doesNotMatch(replay, /Legacy v1 compatibility score/);
});
