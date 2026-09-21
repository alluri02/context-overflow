import assert from "node:assert/strict";
import test from "node:test";
import { hashText } from "@context-overflow/core";
import { ingest } from "@context-overflow/intake";
import {
  createEvidenceAccess,
  createEvidenceCoverageRecord,
  runReviewPipeline,
} from "@context-overflow/review";
import { MemoryReviewStore } from "./review-helpers.ts";

const signal = new AbortController().signal;

test("all evidence occurrences are evaluated beyond the old 120-item limit", async () => {
  const store = new MemoryReviewStore();
  const content = [
    "CI run 900, job build, step compile",
    "Run: npm run build",
    ...Array.from({ length: 35 }, (_, index) =>
      `file-${index}.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.`),
    "Process completed with exit code 1.",
  ].join("\n");
  const intake = await ingest({
    request: "Diagnose why this CI job failed.",
    sources: [{ kind: "text", id: "build-log", content }],
  });
  const { assessment, preparation } = await runReviewPipeline({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return { kind: "manual", policyVersion: "capacity-v1", text, textHash: hashText(text) };
      },
    },
  });
  const record = await createEvidenceCoverageRecord({ store, assessment, preparation });
  assert.ok(record.body.result.evidenceSet.totalOccurrenceCount > 120);
  assert.equal(
    record.body.result.evidenceSet.evaluatedOccurrenceCount,
    record.body.result.evidenceSet.totalOccurrenceCount,
  );
  assert.equal(record.body.result.evidenceSet.truncated, false);
});

test("stored evidence is retrievable only with an explicit capability", async () => {
  const store = new MemoryReviewStore();
  const intake = await ingest({
    request: "Diagnose the failure.",
    sources: [{
      kind: "text",
      id: "build-log",
      content: "Error: synthetic\n    at run (app.ts:1:1)\n",
    }],
  });
  const { assessment, preparation } = await runReviewPipeline({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return { kind: "manual", policyVersion: "retrieval-v1", text, textHash: hashText(text) };
      },
    },
  });
  const optimization = structuredClone(assessment.body.optimization);
  const evidenceId = optimization.noise.preparedContext.context.evidenceManifest[0]?.id;
  assert.ok(evidenceId);
  const coverage = optimization.noise.preparedContext.evidenceCoverage
    .find((entry) => entry.evidenceId === evidenceId);
  assert.ok(coverage);
  coverage.outputRange = null;

  const withoutCapability = await createEvidenceAccess({
    optimization,
    caseHandle: preparation.caseHandle,
    signal,
  });
  assert.equal(withoutCapability.byEvidenceId.get(evidenceId)?.status, "stored-only");

  const withCapability = await createEvidenceAccess({
    optimization,
    caseHandle: preparation.caseHandle,
    retrievalCapability: {
      id: "test-retrieval",
      version: "test-retrieval-v1",
      async canRetrieve() {
        return true;
      },
    },
    signal,
  });
  assert.equal(
    withCapability.byEvidenceId.get(evidenceId)?.status,
    "verified-retrievable",
  );
});
