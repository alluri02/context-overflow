import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hashText } from "@context-overflow/core";
import { ingest, LocalFileScope } from "@context-overflow/intake";
import { createConfiguredSourceResolver } from "@context-overflow/plugin";
import {
  calculatePipelineEvidenceCoverageV2,
  createEvidenceCoverageRecord,
  evidenceCoverageIdentityFor,
  runReviewPipeline,
} from "@context-overflow/review";
import { temporaryDirectory } from "./cli-helpers.ts";
import { MemoryReviewStore } from "./review-helpers.ts";

test("failure-locus scoring does not borrow a stack frame from another failure", async () => {
  const store = new MemoryReviewStore();
  const intake = await ingest({
    request: "Diagnose all failures in this test run.",
    sources: [{
      kind: "text",
      id: "test-log",
      content: [
        "Tests 2 failed",
        "Error: first",
        "    at first.ts:4:1",
        "Error: second",
      ].join("\n"),
    }],
  });
  const { assessment, preparation } = await runReviewPipeline({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return {
          kind: "manual",
          policyVersion: "failure-locus-regression-v1",
          text,
          textHash: hashText(text),
        };
      },
    },
  });
  const record = await createEvidenceCoverageRecord({
    store,
    assessment,
    preparation,
  });
  const locus = record.body.result.parameters.find(({ id }) => id === "failure_locus");
  assert.equal(locus?.status, "partial");
});

test("causal and chronological credit requires model-available supporting evidence", async () => {
  const store = new MemoryReviewStore();
  const intake = await ingest({
    request: "Diagnose why this failure occurred.",
    sources: [{
      kind: "text",
      id: "failure-log",
      content: [
        "Error: outer failure",
        "Caused by: java.io.IOException: connection refused",
        "    at app.Main.run(Main.java:7)",
      ].join("\n"),
    }],
  });
  const { assessment, preparation } = await runReviewPipeline({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return {
          kind: "manual",
          policyVersion: "causal-grounding-regression-v1",
          text,
          textHash: hashText(text),
        };
      },
    },
  });
  const modified = structuredClone(assessment);
  const failure = modified.body.originalAnalysis.projection?.diagnostics.sources[0]?.failures[0];
  assert.ok(failure);
  const retained = new Set(
    failure.evidenceIds.filter((id) =>
      !failure.causalSignals.some((signal) => signal.evidenceIds.includes(id))
      && !failure.frames.some((frame) => {
        const evidence = modified.body.originalAnalysis.projection?.evidence
          .find((item) => item.id === id);
        if (evidence === undefined) return false;
        const artifact = intake.sources.find(({ artifact: source }) =>
          source.id === evidence.sourceId)?.artifact;
        return artifact?.content.slice(
          evidence.range.utf16.start,
          evidence.range.utf16.end,
        ) === frame;
      })),
  );
  for (const entry of modified.body.optimization.noise.preparedContext.evidenceCoverage) {
    if (!retained.has(entry.evidenceId)) entry.outputRange = null;
  }
  const report = await calculatePipelineEvidenceCoverageV2({
    assessment: modified,
    preparation,
    identity: await evidenceCoverageIdentityFor(store, preparation),
  });
  assert.equal(report.status, "available");
  if (report.status !== "available") throw new Error("Expected available coverage.");
  assert.equal(
    report.parameters.find(({ id }) => id === "causal_chain")?.status,
    "absent",
  );
  assert.equal(
    report.parameters.find(({ id }) => id === "event_sequence")?.status,
    "partial",
  );
  assert.equal(report.verdict, "insufficient");
});

test("primary source resolution finds a referenced file in the authorized workspace", async (context) => {
  const directory = await temporaryDirectory(context);
  await mkdir(join(directory, "src"));
  await writeFile(join(directory, "src", "app.ts"), "export const value = 1;\n", "utf8");
  const scope = await LocalFileScope.open(directory);
  const intake = await ingest({
    request: "Fix this failure.",
    sources: [{
      kind: "text",
      id: "log",
      content: "Error: failed at src/app.ts:12\n",
    }],
  });
  const resolver = createConfiguredSourceResolver(intake, scope);
  const resolution = await resolver.resolve({
    failureId: "failure:1",
    sourceId: "log",
    messages: ["Error: failed at src/app.ts:12"],
    frames: [],
    diagnosticEvidenceIds: ["evidence:log:0:31:error-message"],
  }, new AbortController().signal);
  assert.ok(resolution);
  assert.equal(resolution.candidates, 1);
  assert.equal(resolution.exists, true);
  assert.equal(resolution.sourcePath.replaceAll("\\", "/"), "src/app.ts");
});

test("primary source resolution prefers one supplied context file without workspace lookup", async (context) => {
  const directory = await temporaryDirectory(context);
  const sourcePath = join(directory, "provided.ts");
  await writeFile(sourcePath, "export const provided = true;\n", "utf8");
  const intake = await ingest({
    request: "Fix this failure.",
    sources: [{ kind: "file", id: "provided", path: sourcePath }],
  });
  const resolver = createConfiguredSourceResolver(intake);
  const resolution = await resolver.resolve({
    failureId: "failure:1",
    sourceId: "log",
    messages: ["Error: failed at provided.ts:12"],
    frames: [],
    diagnosticEvidenceIds: ["evidence:log:0:31:error-message"],
  }, new AbortController().signal);
  assert.ok(resolution);
  assert.equal(resolution.sourcePath, sourcePath);
});

test("primary source resolution rejects conflicting uploads with the same display name", async () => {
  const intake = await ingest({
    request: "Fix this failure.",
    sources: [
      { kind: "text", id: "first", content: "export const version = 1;\n" },
      { kind: "text", id: "second", content: "export const version = 2;\n" },
    ],
  });
  const named = {
    ...intake,
    sources: intake.sources.map((source) => ({
      ...source,
      artifact: { ...source.artifact, name: "src/app.ts" },
    })),
  };
  const resolution = await createConfiguredSourceResolver(named).resolve({
    failureId: "failure:1",
    sourceId: "log",
    messages: ["Error: failed at src/app.ts:12"],
    frames: [],
    diagnosticEvidenceIds: ["evidence:log:0:30:error-message"],
  }, new AbortController().signal);
  assert.equal(resolution, null);
});

test("primary source resolution fails when supplied context has ambiguous basenames", async (context) => {
  const directory = await temporaryDirectory(context);
  await mkdir(join(directory, "first"));
  await mkdir(join(directory, "second"));
  const first = join(directory, "first", "provided.ts");
  const second = join(directory, "second", "provided.ts");
  await writeFile(first, "export const first = true;\n", "utf8");
  await writeFile(second, "export const second = true;\n", "utf8");
  const intake = await ingest({
    request: "Fix this failure.",
    sources: [
      { kind: "file", id: "first", path: first },
      { kind: "file", id: "second", path: second },
    ],
  });
  const resolver = createConfiguredSourceResolver(intake);
  const resolution = await resolver.resolve({
    failureId: "failure:1",
    sourceId: "log",
    messages: ["Error: failed at provided.ts:12"],
    frames: [],
    diagnosticEvidenceIds: ["evidence:log:0:31:error-message"],
  }, new AbortController().signal);
  assert.equal(resolution, null);
});

test("primary source resolution refuses an ambiguous basename", async (context) => {
  const directory = await temporaryDirectory(context);
  await mkdir(join(directory, "first"));
  await mkdir(join(directory, "second"));
  await writeFile(join(directory, "first", "app.ts"), "export const first = 1;\n", "utf8");
  await writeFile(join(directory, "second", "app.ts"), "export const second = 2;\n", "utf8");
  const scope = await LocalFileScope.open(directory);
  const intake = await ingest({
    request: "Fix this failure.",
    sources: [{
      kind: "text",
      id: "log",
      content: "Error: failed at app.ts:12\n",
    }],
  });
  const resolver = createConfiguredSourceResolver(intake, scope);
  const resolution = await resolver.resolve({
    failureId: "failure:1",
    sourceId: "log",
    messages: ["Error: failed at app.ts:12"],
    frames: [],
    diagnosticEvidenceIds: ["evidence:log:0:27:error-message"],
  }, new AbortController().signal);
  assert.equal(resolution, null);
});

test("primary source resolution uses the first frame instead of merging every stack path", async (context) => {
  const directory = await temporaryDirectory(context);
  await mkdir(join(directory, "src"));
  await writeFile(join(directory, "src", "app.ts"), "export const app = 1;\n", "utf8");
  await writeFile(join(directory, "src", "index.ts"), "export const index = 2;\n", "utf8");
  const scope = await LocalFileScope.open(directory);
  const intake = await ingest({
    request: "Fix this failure.",
    sources: [{
      kind: "text",
      id: "log",
      content: [
        "Error: failed",
        "    at primary (src/app.ts:12:3)",
        "    at caller (src/index.ts:20:1)",
      ].join("\n"),
    }],
  });
  const resolver = createConfiguredSourceResolver(intake, scope);
  const resolution = await resolver.resolve({
    failureId: "failure:1",
    sourceId: "log",
    messages: ["Error: failed"],
    frames: [
      "at primary (src/app.ts:12:3)",
      "at caller (src/index.ts:20:1)",
    ],
    diagnosticEvidenceIds: ["evidence:log:0:12:error-message"],
  }, new AbortController().signal);
  assert.ok(resolution);
  assert.equal(resolution.sourcePath.replaceAll("\\", "/"), "src/app.ts");
});

test("primary source resolution does not claim existence without an authorized workspace", async () => {
  const intake = await ingest({
    request: "Fix this failure.",
    sources: [{
      kind: "text",
      id: "source",
      content: "Error at app.ts:12\n",
    }],
  });
  const resolver = createConfiguredSourceResolver(intake);
  const resolution = await resolver.resolve({
    failureId: "failure:1",
    sourceId: "source",
    messages: ["Error at app.ts:12"],
    frames: [],
    diagnosticEvidenceIds: ["evidence:source:0:18:error-message"],
  }, new AbortController().signal);
  assert.equal(resolution, null);
});

test("workspace-resolved bug-fix source is not retained as a critical completeness gap", async (context) => {
  const directory = await temporaryDirectory(context);
  await mkdir(join(directory, "src"));
  await writeFile(join(directory, "src", "app.ts"), "export const value = 1;\n", "utf8");
  const scope = await LocalFileScope.open(directory);
  const store = new MemoryReviewStore();
  const intake = await ingest({
    request: "Fix this build failure.",
    sources: [{
      kind: "text",
      id: "build-log",
      content: "src/app.ts(12,3): error TS2322: Type 'string' is not assignable to type 'number'.\n",
    }],
  });
  const { assessment, preparation } = await runReviewPipeline({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return {
          kind: "manual",
          policyVersion: "workspace-source-gap-v1",
          text,
          textHash: hashText(text),
        };
      },
    },
  });
  const record = await createEvidenceCoverageRecord({
    store,
    assessment,
    preparation,
    ports: {
      primarySourceResolver: createConfiguredSourceResolver(intake, scope),
    },
  });
  assert.equal(
    record.body.result.parameters.find(({ id }) =>
      id === "primary_failure_point_resolution")?.status,
    "satisfied",
  );
  assert.notEqual(
    record.body.result.parameters.find(({ id }) =>
      id === "evidence_completeness")?.status,
    "absent",
  );
  assert.equal(
    record.body.result.failedGates.some(({ id }) => id === "critical-evidence-complete"),
    false,
  );
});

test("bug-fix scoring remains bounded with 35 resolved material failures", async (context) => {
  const directory = await temporaryDirectory(context);
  await mkdir(join(directory, "src"));
  const lines: string[] = [];
  for (let index = 1; index <= 35; index += 1) {
    await writeFile(
      join(directory, "src", `file-${index}.ts`),
      `export const value${index} = ${index};\n`,
      "utf8",
    );
    lines.push(
      `src/file-${index}.ts(${index},1): error TS2322: Failure ${index} is not assignable.`,
    );
  }
  const scope = await LocalFileScope.open(directory);
  const store = new MemoryReviewStore();
  const intake = await ingest({
    request: "Fix all build failures.",
    sources: [{ kind: "text", id: "build-log", content: `${lines.join("\n")}\n` }],
  });
  const { assessment, preparation } = await runReviewPipeline({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return {
          kind: "manual",
          policyVersion: "multi-failure-capacity-v1",
          text,
          textHash: hashText(text),
        };
      },
    },
  });
  const record = await createEvidenceCoverageRecord({
    store,
    assessment,
    preparation,
    ports: {
      primarySourceResolver: createConfiguredSourceResolver(intake, scope),
    },
  });
  assert.equal(record.body.result.status, "available");
  assert.ok(record.body.result.parameters.every(({ supportingEvidenceIds }) =>
    supportingEvidenceIds.length <= 16));
});

test("run relevance is partial when reported failures exceed parsed failures", async () => {
  const store = new MemoryReviewStore();
  const intake = await ingest({
    request: "Diagnose all failures.",
    sources: [{
      kind: "text",
      id: "test-log",
      content: "Tests 5 failed\nError: only parsed failure\n",
    }],
  });
  const { assessment, preparation } = await runReviewPipeline({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return {
          kind: "manual",
          policyVersion: "failure-set-bound-v1",
          text,
          textHash: hashText(text),
        };
      },
    },
  });
  const record = await createEvidenceCoverageRecord({
    store,
    assessment,
    preparation,
  });
  assert.equal(
    record.body.result.parameters.find(({ id }) => id === "run_relevance")?.status,
    "partial",
  );
});
