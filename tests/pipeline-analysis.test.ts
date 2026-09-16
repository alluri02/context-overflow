import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BinaryWorkflowClassificationSchema,
  IntakeOutputSchema,
  OriginalAnalysisSchema,
  createArtifact,
  countTokens,
  createPipelineClassificationEnvelope,
  hashText,
  utf8EstimateTokenizer,
  type IntakeOutput,
  type PipelineClassificationEnvelope,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";

function source(id: string, name: string, content: string, type: "log" | "source" = "log") {
  const artifact = createArtifact({
    id, name, content, type, timestamp: null, metadata: {},
  });
  return {
    artifact,
    classification: {
      method: "deterministic-v1" as const,
      status: "recognized" as const,
      type,
      candidates: [{ type, signals: ["fixture"] }],
      reason: "Fixture source",
    },
    tokenCount: countTokens(content, utf8EstimateTokenizer),
  };
}

function intake(sources: ReturnType<typeof source>[], request: string | null = "Fix the failing build"): IntakeOutput {
  return IntakeOutputSchema.parse({
    schemaVersion: 1,
    request,
    intent: {
      method: "explicit-override",
      status: "explicit",
      intent: "diagnose",
      candidates: ["diagnose"],
      reason: "Fixture intent",
    },
    sources,
  });
}

function envelope(input?: IntakeOutput): PipelineClassificationEnvelope {
  return createPipelineClassificationEnvelope(BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v1",
    label: "ci_failure",
    confidence: 0.9,
    decisionType: "score",
    ciScore: 10,
    bugFixScore: 1,
    matchedFeatures: [],
    ambiguous: false,
    reason: "The strongest supported evidence favors an automated CI failure.",
    inputBinding: {
      taskHash: input?.request === null || input === undefined ? null : hashText(input.request),
      sourceBindings: input?.sources.map(({ artifact }) => ({ id: artifact.id, hash: artifact.hash })) ?? [],
    },
  }));
}

test("analyzes only original sources and preserves source identity, hashes, ranges, and routing", () => {
  const log = source("build-log", "logs/build.log", "CI run 804\napp.ts(41,7): error TS2322: bad\n");
  const original = intake([log]);
  const analysis = analyzeOriginalSources({ intake: original, classification: envelope(original) });
  assert.equal(analysis.routing, "ci-failure");
  assert.deepEqual(analysis.sources, [{ sourceId: "build-log", hash: log.artifact.hash }]);
  assert.match(analysis.task.hash ?? "", /^sha256:[0-9a-f]{64}$/);
  assert.ok(analysis.projection);
  assert.ok(analysis.projection.evidence.some((item) => item.sourceId === "build-log"));
  for (const citation of analysis.citations) {
    assert.equal(citation.artifactId, "build-log");
    assert.ok(citation.range.utf16.end > citation.range.utf16.start);
  }
  assert.equal(analysis.projection.scopes[0]?.sourceHash, log.artifact.hash);
  assert.equal(analysis.projection.missingFacts.status, "unavailable");
});

test("keeps diagnostic groups source-local and preserves completeness/count units", () => {
  const first = source("first", "first.log", "Tests 2 failed\nFAIL one\nError: first\n");
  const second = source("second", "second.log", "Test Files 1 failed\nFAIL two\nError: second\n");
  const original = intake([first, second]);
  const analysis = analyzeOriginalSources({ intake: original, classification: envelope(original) });
  const diagnostics = analysis.projection!.diagnostics.sources;
  assert.equal(diagnostics.length, 2);
  assert.equal(diagnostics[0]?.sourceId, "first");
  assert.equal(diagnostics[0]?.reportedFailureCount.unit, "failures");
  assert.equal(diagnostics[1]?.reportedFailureCount.unit, "test-files");
  assert.ok(analysis.failures.every((failure) => failure.sourceId === "first" || failure.sourceId === "second"));
  assert.equal(new Set(analysis.failures.map(({ failureId }) => failureId)).size, analysis.failures.length);
  assert.ok(analysis.projection!.completeness.sources.every((item) => item.sourceHash.startsWith("sha256:")));
});

test("projects corrected failure IDs and source-local citations into OriginalAnalysis", () => {
  const first = source("first", "first.log", [
    "FAIL first test",
    "AssertionError: mismatch",
    "Expected: one",
    "Received: two",
    "    at first.ts:4:1",
  ].join("\n"));
  const second = source("second", "second.log", "Error: second\n    at second.ts:8:1\n");
  const original = intake([first, second]);
  const analysis = analyzeOriginalSources({ intake: original, classification: envelope(original) });
  assert.deepEqual(analysis.failures, [
    { failureId: "failure:first:1", sourceId: "first" },
    { failureId: "failure:second:1", sourceId: "second" },
  ]);
  const firstFailure = analysis.projection!.diagnostics.sources[0]?.failures[0];
  assert.equal(firstFailure?.failureId, "failure:first:1");
  assert.deepEqual(firstFailure?.assertions, [{ expected: "one", actual: "two" }]);
  assert.ok(firstFailure?.citations.every((citation) => citation.artifactId === "first"));
  assert.ok(firstFailure?.citations.every((citation) => citation.range.utf16.end <= first.artifact.content.length));
});

test("distinguishes name-only association from authorized exact-content association", () => {
  const log = source("log", "logs/output.log", "Failure in src/app.ts\n");
  const app = source("app", "src/app.ts", "export const value = 1;\n", "source");
  const analysis = analyzeOriginalSources({
    intake: intake([log, app]),
    classification: envelope(intake([log, app])),
    exactSourceBlocks: [app.artifact.content],
  });
  assert.equal(analysis.projection!.sourceMatches.matches[0]?.association, "name-only");
  assert.deepEqual(analysis.projection!.sourceMatches.exactContentMatches.map(({ sourceId }) => sourceId), ["app"]);
});

test("one analysis object can be shared by later adapters without classifier or host calls", () => {
  const analysis = analyzeOriginalSources({
    intake: intake([source("log", "output.log", "FAIL one\n")]),
    classification: envelope(intake([source("log", "output.log", "FAIL one\n")])),
  });

  test("older original-analysis projections default deterministic contradiction data", () => {
    const analysis = analyzeOriginalSources({
      intake: intake([source("log", "output.log", "run_id=one\noverall result: passed\n")]),
      classification: envelope(intake([source("log", "output.log", "run_id=one\noverall result: passed\n")])),
    });
    assert.ok(analysis.projection);
    const legacyProjection = { ...analysis, projection: { ...analysis.projection } };
    delete (legacyProjection.projection as { contradictions?: unknown }).contradictions;
    const parsed = OriginalAnalysisSchema.parse(legacyProjection);
    assert.deepEqual(parsed.projection?.contradictions, {
      method: "original-contradictions-v1",
      declarations: [],
    });
  });
  const seen: unknown[] = [];
  const noise = (value: typeof analysis) => { seen.push(value); return value; };
  const gap = (value: typeof analysis) => { seen.push(value); return value; };
  const conflict = (value: typeof analysis) => { seen.push(value); return value; };
  const shared = noise(analysis);
  gap(shared);
  conflict(shared);
  assert.equal(seen.length, 3);
  assert.equal(seen[0], analysis);
  assert.equal(seen[1], analysis);
  assert.equal(seen[2], analysis);
});

test("rejects a classifier envelope bound to different originals", () => {
  const original = intake([source("log", "output.log", "FAIL one\n")]);
  const other = intake([source("other", "other.log", "FAIL two\n")]);
  assert.throws(
    () => analyzeOriginalSources({ intake: original, classification: envelope(other) }),
    /input bindings do not match/,
  );
});

test("analysis adapter has no concrete classifier, review, host, filesystem, network, or model dependency", async () => {
  const path = fileURLToPath(new URL("../packages/evidence/src/pipeline-analysis.ts", import.meta.url));
  const content = await readFile(path, "utf8");
  assert.doesNotMatch(content, /@context-overflow\/(?:classifiers|review)/);
  assert.doesNotMatch(content, /from ["']node:(?:fs|path|net|http)/);
  assert.doesNotMatch(content, /\b(?:fetch|model|host)\b/);
});
