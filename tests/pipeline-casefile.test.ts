import assert from "node:assert/strict";
import test from "node:test";
import {
  CaseFileSchema, caseFileReplayPrompt, diffCaseFiles, exportCaseFile, readCaseFile, renderIssueBody, verifyCaseFile,
} from "@context-overflow/casefile";
import type { CaseFile } from "@context-overflow/casefile";
import { hashText } from "@context-overflow/core";
import { ingest } from "@context-overflow/intake";
import { preparePipelineReview } from "../apps/plugin/dist/pipeline-composition.js";
import { MemoryReviewStore } from "./review-helpers.ts";

const CONTENT = [
  "PASS setup",
  "-----",
  ...Array.from({ length: 12 }, () => "INFO: heartbeat ok"),
  "FAIL expected marker",
  "ERROR: synthetic failure",
  "Output truncated: additional detail was not captured.",
  "CONFLICT: expected one; received two",
].join("\n") + "\n";

async function pipelineCaseFile(kind: "manual" | "configured-handoff" = "manual"): Promise<CaseFile> {
  const store = new MemoryReviewStore();
  const intake = await ingest({
    request: "Diagnose the failed CI build.",
    sources: [{ kind: "text", id: "build-log", content: CONTENT }],
  });
  const review = await preparePipelineReview({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return { kind, policyVersion: "test-projection-v1", text, textHash: hashText(text) };
      },
    },
  });
  return exportCaseFile(store, review.binding.anchorCaseHandle, {
    producedAt: "2026-09-17T00:00:00.000Z",
  });
}

test("pipeline case files export, import, replay and diff without recomputation", async () => {
  const file = await pipelineCaseFile();
  assert.equal(file.schemaVersion, 3);
  assert.equal(file.method, "case-file-v3");
  if (file.schemaVersion !== 3) throw new Error("Expected pipeline case-file v3.");
  assert.ok(file.pipeline);
  assert.equal(file.pipeline.classification.classifierVersion, "binary-workflow-rules-v2");
  assert.equal(file.pipeline.classificationEnvelope.routing.kind, file.pipeline.classification.routing);
  assert.equal(file.pipeline.protection.status, "not-implemented");
  assert.equal(file.pipeline.verification.decision, "not-evaluated");
  assert.equal(file.evidenceCoverage.status, "available");
  assert.equal(file.gate.reportDigest, file.evidenceCoverage.reportDigest);
  assert.equal(file.pipeline.projectionIdentity.digest, file.pipeline.projection.textHash);
  assert.ok(file.pipeline.cq.evaluations.length === 8);
  assert.ok(file.pipeline.cq.findings.length > 0);
  assert.deepEqual(CaseFileSchema.parse(file), file);
  assert.deepEqual(readCaseFile(Buffer.from(JSON.stringify(file), "utf8")), file);
  assert.ok(verifyCaseFile(file).checks.every((check) => check.passed));
  assert.match(caseFileReplayPrompt(file), /binary-workflow-rules-v2/);
  assert.match(caseFileReplayPrompt(file), /Evidence Coverage v2/);
  assert.equal(diffCaseFiles(file, file).pipelineChanged, false);

  const changed = await pipelineCaseFile("configured-handoff");
  const diff = diffCaseFiles(file, changed);
  assert.equal(diff.pipelineChanged, true);
  assert.equal(diff.evidenceChanged, false);
  assert.match(renderIssueBody(file), /Pipeline assessment/);
});

test("pipeline case-file replay and verification are offline and do not invoke external calls", async () => {
  const file = await pipelineCaseFile();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    throw new Error("network access is not allowed during case-file replay");
  }) as typeof fetch;
  try {
    assert.deepEqual(readCaseFile(Buffer.from(JSON.stringify(file), "utf8")), file);
    verifyCaseFile(file);
    caseFileReplayPrompt(file);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 0);
});

test("changing each new nested pipeline field category fails without resealing", async () => {
  const file = await pipelineCaseFile();
  assert.equal(file.schemaVersion, 3);
  if (file.schemaVersion !== 3) throw new Error("Expected pipeline case-file v3.");
  assert.ok(file.pipeline);
  assert.ok(file.pipeline.cq.findings[0]);

  const classification = structuredClone(file);
  classification.pipeline.classificationEnvelope.binary.reason += " tampered";
  assert.throws(() => verifyCaseFile(classification), /body-digest|invalid context-overflow case file|not a valid|pipeline-binding/);

  const finding = structuredClone(file);
  finding.pipeline.cq.findings[0] = {
    ...finding.pipeline.cq.findings[0]!,
    evidenceCoverage: finding.pipeline.cq.findings[0]!.evidenceCoverage === "unknown" ? "absent" : "unknown",
  };
  assert.throws(() => verifyCaseFile(finding), /body-digest|invalid context-overflow case file|not a valid|pipeline-binding/);

  const score = structuredClone(file);
  score.evidenceCoverage.coverage = score.evidenceCoverage.coverage === null
    ? 1 : Math.min(100, score.evidenceCoverage.coverage + 1);
  assert.throws(() => verifyCaseFile(score), /body-digest|invalid context-overflow case file|not a valid|pipeline-binding/);

  const projection = structuredClone(file);
  projection.pipeline.projection.text = `${projection.pipeline.projection.text} tampered`;
  assert.throws(() => verifyCaseFile(projection), /body-digest|invalid context-overflow case file|not a valid|pipeline-binding/);
});
