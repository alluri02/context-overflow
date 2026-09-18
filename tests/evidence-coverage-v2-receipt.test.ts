import assert from "node:assert/strict";
import test from "node:test";
import {
  createReceiptSummary,
  projectPipelineSummary,
  startPipelineReview,
} from "@context-overflow/review";
import { projectReceipt } from "../apps/plugin/dist/contracts.js";
import { parseSummary } from "../apps/preview/src/ui/api.ts";
import { prepareGoldenPipeline } from "./evidence-coverage-v2-golden-helpers.ts";

test("pipeline receipt v2 exposes Evidence Coverage first and no public legacy score", async (context) => {
  const prepared = await prepareGoldenPipeline(context, "ci-noise-gap");
  const review = await startPipelineReview(prepared.store, prepared.assessment);
  const summary = createReceiptSummary(review);
  assert.equal(summary.schemaVersion, 2);
  if (summary.schemaVersion !== 2) throw new Error("Expected pipeline receipt v2.");

  assert.equal(summary.evidenceCoverage.coverage, 92.5);
  assert.equal(summary.gate.reportDigest, summary.evidenceCoverage.reportDigest);
  assert.equal(summary.pipeline.verification.source, "verification-placeholder-v1");
  const projection = projectPipelineSummary(summary.pipeline);
  assert.equal(projection.schemaVersion, 2);
  assert.equal(Object.hasOwn(projection, "legacySufficiency"), false);
  assert.equal(Object.hasOwn(projection, "evidenceCoverageV2"), false);

  const transport = projectReceipt(summary);
  assert.equal(transport.schemaVersion, 2);
  assert.equal(transport.evidenceCoverage.coverage, 92.5);
  const encoded = JSON.stringify(transport);
  assert.equal(encoded.includes("legacyScore"), false);
  assert.equal(encoded.includes("legacySufficiency"), false);
  assert.equal(encoded.includes("evidenceCoverageV2"), false);
  assert.equal(encoded.includes("\"sufficiency\""), false);
  assert.deepEqual(parseSummary(JSON.parse(JSON.stringify(summary))), summary);
});
