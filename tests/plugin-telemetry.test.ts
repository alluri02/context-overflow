import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { aggregateAudit, readAuditDirectory } from "@context-overflow/observability";
import { createAutomaticPasteWorkflow } from "../apps/plugin/dist/paste-workflow.js";
import { temporaryDirectory } from "./cli-helpers.ts";

test("automatic paste production telemetry writes a replayable ContextAssessment session", async (context) => {
  const directory = await temporaryDirectory(context);
  const auditRoot = join(directory, "telemetry");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"), {
    telemetry: {
      auditRoot,
      appVersion: "0.3.0",
      host: "copilot",
    },
  });
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  const result = await workflow.handlePrompt(`Fix this failing test\n\n${source}`);
  assert.equal(result.kind, "review");
  const pending = await workflow.current();
  assert.ok(pending?.schemaVersion === 2 && pending.pipeline !== null);
  const request = {
    binding: pending.binding,
    projectionDigest: pending.pipeline.projectionDigest,
  };
  await workflow.recordPresented(request);
  assert.equal((await workflow.writeGate())?.decision, "deny");
  let sent = "";
  await workflow.continueWithPreparedContext(request, async (prompt) => {
    sent = prompt;
  });
  assert.ok(sent.length > 0);
  assert.notEqual((await workflow.writeGate())?.decision, "deny");
  await workflow.completeActiveTurn();
  await workflow.closeTelemetry(true);

  const dataset = await readAuditDirectory(auditRoot);
  const report = aggregateAudit(dataset);
  assert.equal(report.metrics.sessions, 1);
  assert.equal(report.metrics.assessments, 1);
  assert.equal(report.metrics.suggestions, 1);
  assert.equal(report.metrics.acceptances, 1);
  assert.equal(report.metrics.acceptedContexts, 1);
  assert.equal(report.metrics.submissions, 1);
  assert.equal(report.metrics.submitted, 1);
  assert.equal(report.assessment.workflows, 1);
  assert.equal(report.assessment.signals.length, 7);
  assert.equal(report.quality.issues.length, 0);
  assert.equal(await readFile(join(auditRoot, ".gitignore"), "utf8"), "*\n!.gitignore\n");

  const events = dataset.sessions[0]?.events.map((event) => event.eventType) ?? [];
  assert.deepEqual(events, [
    "producer.started",
    "session.started",
    "preparation.started",
    "preparation.completed",
    "suggestion.presented",
    "gate.evaluated",
    "suggestion.decided",
    "submission.started",
    "submission.finished",
    "gate.evaluated",
    "session.ended",
    "producer.stopped",
  ]);
  const sessionId = dataset.sessions[0]?.id;
  assert.ok(sessionId);
  const eventFiles = await readdir(join(auditRoot, "sessions", `${sessionId}.session`, "events"));
  const eventFile = eventFiles[0];
  assert.ok(eventFile);
  const raw = await readFile(join(auditRoot, "sessions", `${sessionId}.session`, "events", eventFile), "utf8");
  assert.ok(!raw.includes("RateTable.cs"));
  assert.ok(!raw.includes("not ok 421"));
});

test("an unavailable optional audit root never blocks automatic paste preparation", async (context) => {
  const directory = await temporaryDirectory(context);
  const errors: string[] = [];
  const unavailable = join(directory, "not-a-directory");
  await writeFile(unavailable, "occupied");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"), {
    telemetry: {
      auditRoot: unavailable,
      appVersion: "0.3.0",
      host: "copilot",
      onError: (code) => {
        errors.push(code);
        throw new Error("A diagnostic callback must not affect the workflow.");
      },
    },
  });
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  const result = await workflow.handlePrompt(`Fix this failing test\n\n${source}`);
  assert.equal(result.kind, "review");
  assert.deepEqual(errors, ["audit-unavailable"]);
});

test("an extension restart reuses the audit session and opens a new producer stream", async (context) => {
  const directory = await temporaryDirectory(context);
  const auditRoot = join(directory, "telemetry");
  const workflowRoot = join(directory, "automatic-paste");
  const options = { telemetry: { auditRoot, appVersion: "0.3.0", host: "copilot" as const } };
  const first = createAutomaticPasteWorkflow(workflowRoot, options);
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  assert.equal((await first.handlePrompt(`Fix this failing test\n\n${source}`)).kind, "review");
  await first.closeTelemetry();
  const initial = await readAuditDirectory(auditRoot);
  const sessionId = initial.sessions[0]?.id;
  assert.ok(sessionId);

  const restarted = createAutomaticPasteWorkflow(workflowRoot, options);
  assert.equal((await restarted.current())?.stage, "awaiting-decision");
  await restarted.closeTelemetry();

  const reread = await readAuditDirectory(auditRoot);
  assert.equal(reread.sessions.length, 1);
  assert.equal(reread.sessions[0]?.id, sessionId);
  const streams = await readdir(join(auditRoot, "sessions", `${sessionId}.session`, "events"));
  assert.equal(streams.length, 2);
  assert.ok(!reread.sessions[0]?.issues.some((issue) => issue.code === "stream-unclosed"));
});

test("an edited unassessed prompt invalidates the offer instead of claiming assessment acceptance", async (context) => {
  const directory = await temporaryDirectory(context);
  const auditRoot = join(directory, "telemetry");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"), {
    telemetry: { auditRoot, appVersion: "0.3.0", host: "copilot" },
  });
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  await workflow.handlePrompt(`Fix this failing test\n\n${source}`);
  const state = await workflow.current();
  assert.ok(state?.schemaVersion === 2 && state.pipeline !== null);
  const request = { binding: state.binding, projectionDigest: state.pipeline.projectionDigest };
  await workflow.recordPresented(request);
  await workflow.continueWithPreparedContext({
    ...request,
    prompt: `${state.summary.suggestedPrompt}\n\nAdditional user edit.`,
  }, async () => undefined);
  await workflow.closeTelemetry(true);

  const report = aggregateAudit(await readAuditDirectory(auditRoot));
  assert.equal(report.metrics.suggestions, 1);
  assert.equal(report.metrics.acceptances, 0);
  assert.equal(report.metrics.invalidated, 1);
  assert.equal(report.metrics.submissions, 0);
  assert.equal(report.quality.issues.length, 0);
});
