import assert from "node:assert/strict";
import test from "node:test";
import {
  PreparedContextSchema,
  scoreSufficiency,
  type LegacyScoreInput,
} from "@context-overflow/core";
import { scoreWithLegacySufficiency } from "@context-overflow/review";
import { extractEvidence } from "@context-overflow/evidence";
import { intakeOf } from "./evidence-helpers.ts";

function cancellation() {
  return { signal: new AbortController().signal };
}

function input(): LegacyScoreInput {
  const intake = intakeOf([{
    id: "log",
    content: [
      "ERROR settling batch",
      "System.InvalidOperationException: failed",
      "   at Worker.Run() in /src/Worker.cs:line 4",
      "Command: dotnet test",
      "",
    ].join("\n"),
  }], "diagnose");
  const evidence = extractEvidence(intake).evidence;
  const tokenCount = intake.sources[0]!.tokenCount;
  return {
    intake,
    preparedContext: PreparedContextSchema.parse({
      schemaVersion: 1,
      method: "reversible-v1",
      caseHandle: `blob:sha256:${"2".repeat(64)}`,
      context: {
        schemaVersion: 1,
        id: "context",
        preparedText: intake.sources[0]!.artifact.content,
        evidenceManifest: evidence,
        retrievalIndex: [],
        transformations: [],
        warnings: [],
        readiness: { status: "ready" },
      },
      mappings: [],
      evidenceCoverage: [],
      tokenChange: { before: tokenCount, after: tokenCount, delta: 0 },
    }),
  };
}

test("legacy score adapter is byte/numeric-equivalent to scoreSufficiency", async () => {
  const value = input();
  const expected = scoreSufficiency({
    intent: value.intake.intent.intent,
    intentStatus: value.intake.intent.status,
    sources: value.intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name, content: artifact.content })),
    evidence: value.preparedContext.context.evidenceManifest,
    readiness: value.preparedContext.context.readiness,
    integrity: "validated",
  });
  const actual = await scoreWithLegacySufficiency(value, cancellation());
  assert.deepEqual(actual, expected);
  assert.equal(actual.method, "evidence-sufficiency-v1");
  assert.notEqual(actual.score, actual.percent);
});

test("legacy score preserves incomplete evidence and propagates malformed/cancelled/error paths", async () => {
  const value = input();
  const incomplete = {
    ...value,
    preparedContext: {
      ...value.preparedContext,
      context: { ...value.preparedContext.context, evidenceManifest: [] },
    },
  };
  const report = await scoreWithLegacySufficiency(incomplete, cancellation());
  assert.notEqual(report.verdict, "sufficient");
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(() => scoreWithLegacySufficiency(value, { signal: aborted.signal }), { name: "AbortError" });
  await assert.rejects(() => scoreWithLegacySufficiency({ ...value, intake: { ...value.intake, sources: [] } }, cancellation()));
});

test("score errors remain explicit rather than becoming a successful report", async () => {
  const value = input();
  const malformed = {
    ...value,
    preparedContext: { ...value.preparedContext, context: { ...value.preparedContext.context, readiness: { status: "unknown" } } },
  };
  await assert.rejects(() => scoreWithLegacySufficiency(malformed as LegacyScoreInput, cancellation()));
});
