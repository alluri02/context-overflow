import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { aggregateAudit, projectContextAssessment, readAuditDirectory } from "@context-overflow/observability";
import { countTokens, utf8EstimateTokenizer } from "@context-overflow/core";
import { ModelReviewViewSchema } from "@context-overflow/model-selection";
import { FileSystemStore } from "@context-overflow/retrieval";
import { loadReview } from "@context-overflow/review";
import { createAutomaticPasteWorkflow } from "../apps/plugin/dist/paste-workflow.js";
import { openAutomaticPasteAudit } from "../apps/plugin/dist/telemetry.js";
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
  const modelAdvice = ModelReviewViewSchema.parse({
    schemaVersion: 1,
    adviceId: "abc00018-0000-4000-8000-000000000000",
    result: {
      schemaVersion: 1,
      method: "post-context-model-selection-v1",
      promptOrigin: "suggested",
      binding: {
        promptDigest: pending.pipeline.projectionDigest,
        reviewGeneration: pending.binding.generation,
        reviewRevision: pending.binding.revision,
      },
      status: "ready",
      action: "recommend-model",
      currentModelId: "gpt-5.4-mini",
      recommendedModelId: "gpt-5.6-sol",
      eligibleModelIds: ["gpt-5.4-mini", "gpt-5.6-sol"],
      reasons: ["A deeper-reasoning model is recommended for this assessed context."],
      inputTokens: countTokens(pending.summary.suggestedPrompt, utf8EstimateTokenizer),
      automaticRouting: false,
    },
    availableModels: [
      { id: "gpt-5.4-mini", name: "GPT 5.4 mini", enabled: true },
      { id: "gpt-5.6-sol", name: "GPT 5.6 Sol", enabled: true },
    ],
    catalogStatus: "available",
    observedCurrentModelId: "gpt-5.4-mini",
    policyVersion: "curated-default-1",
    currentContextWindowTokens: 128_000,
    currentModelCostPerMillionTokens: 0.5,
    recommendedModelCostPerMillionTokens: 2,
    facts: [],
    decision: "pending",
    canAccept: true,
    message: "Selecting a model is separate from approving or sending the prompt.",
  });
  await workflow.recordModelSelectionAssessment(modelAdvice);
  await workflow.recordModelSelectionDecision(
    ModelReviewViewSchema.parse({ ...modelAdvice, decision: "rejected", canAccept: false }),
    "reject",
  );
  assert.equal((await workflow.writeGate())?.decision, "deny");
  let sent = "";
  await workflow.continueWithPreparedContext(request, async (prompt) => {
    sent = prompt;
  });
  assert.ok(sent.length > 0);
  const expectedDecision = pending.summary.verdict === "sufficient"
    ? "allow"
    : pending.summary.verdict === "partial" ? "caution" : "deny";
  assert.equal((await workflow.writeGate())?.decision, expectedDecision);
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
  assert.equal(report.modelSelection.assessments, 1);
  assert.equal(report.modelSelection.recommendations, 1);
  assert.equal(report.modelSelection.decisions.rejected, 1);
  assert.equal(report.quality.issues.length, 0);
  assert.equal(await readFile(join(auditRoot, ".gitignore"), "utf8"), "*\n!.gitignore\n");

  const events = dataset.sessions[0]?.events.map((event) => event.eventType) ?? [];
  assert.deepEqual(events, [
    "producer.started",
    "session.started",
    "preparation.started",
    "preparation.completed",
    "suggestion.presented",
    "model-selection.assessed",
    "model-selection.decided",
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
  assert.ok(!raw.includes(pending.summary.suggestedPrompt));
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

test("every production preparation revision persists its exact ContextAssessment and CQ outcomes", async (context) => {
  const directory = await temporaryDirectory(context);
  const auditRoot = join(directory, "telemetry");
  const workflowRoot = join(directory, "automatic-paste");
  const workflow = createAutomaticPasteWorkflow(workflowRoot, {
    telemetry: { auditRoot, appVersion: "0.3.0", host: "copilot" },
  });
  const source = await readFile("fixtures/ask/missing-the-cause.tap", "utf8");
  await workflow.handlePrompt(`Fix this failing test\n\n${source}`);
  const firstState = await workflow.current();
  assert.ok(firstState?.schemaVersion === 2 && firstState.pipeline !== null);
  const store = await FileSystemStore.open(join(workflowRoot, "store"), { create: false });
  const firstReview = await loadReview(store, firstState.anchor, firstState.binding);
  assert.ok(firstReview.pipeline?.body.contextAssessment);

  const secondState = await workflow.addEvidence([
    "Caused by: Error: total returned the wrong value",
    "at total (total.ts:7:3)",
    "Expected: 4",
    "Received: 3",
  ].join("\n"), "total.test-output.txt", "added-cause");
  assert.ok(secondState.schemaVersion === 2 && secondState.pipeline !== null);
  const secondReview = await loadReview(store, secondState.anchor, secondState.binding);
  assert.ok(secondReview.pipeline?.body.contextAssessment);
  await workflow.closeTelemetry(true);

  const dataset = await readAuditDirectory(auditRoot);
  const snapshots = dataset.sessions[0]?.events
    .filter((event) => event.eventType === "preparation.completed")
    .map((event) => event.payload.snapshot) ?? [];
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0]?.revision, 1);
  assert.equal(snapshots[1]?.revision, 2);
  assert.deepEqual(
    snapshots[0]?.contextAssessment,
    projectContextAssessment(firstReview.pipeline.body.contextAssessment),
  );
  assert.deepEqual(
    snapshots[1]?.contextAssessment,
    projectContextAssessment(secondReview.pipeline.body.contextAssessment),
  );
  assert.ok(snapshots.every((snapshot) =>
    snapshot.contextAssessment.signals.length === 7
    && snapshot.contextAssessment.signals.every((signal) =>
      signal.hit === (signal.outcome === "detected"))));
  assert.notEqual(snapshots[0]?.pipeline.assessmentDigest, snapshots[1]?.pipeline.assessmentDigest);
});

test("a failed host send finishes the submission honestly and leaves no dangling attempt", async (context) => {
  const directory = await temporaryDirectory(context);
  const auditRoot = join(directory, "telemetry");
  const workflowRoot = join(directory, "automatic-paste");
  const options = { telemetry: { auditRoot, appVersion: "0.3.0", host: "copilot" as const } };
  const workflow = createAutomaticPasteWorkflow(workflowRoot, options);
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  assert.equal((await workflow.handlePrompt(`Fix this failing test\n\n${source}`)).kind, "review");
  const pending = await workflow.current();
  assert.ok(pending?.schemaVersion === 2 && pending.pipeline !== null);
  const request = { binding: pending.binding, projectionDigest: pending.pipeline.projectionDigest };
  await workflow.recordPresented(request);

  const stageBeforeSend = (await workflow.current())?.stage;
  await assert.rejects(
    workflow.continueWithPreparedContext(request, async () => {
      throw new Error("The host session.send rejected before delivery.");
    }),
    /session\.send rejected/,
  );
  // Telemetry observes the failed send; it must not rewrite the workflow or canvas state.
  assert.equal(stageBeforeSend, "awaiting-decision");
  assert.equal((await workflow.current())?.stage, "active");
  await workflow.closeTelemetry(true);

  const dataset = await readAuditDirectory(auditRoot);
  const events = dataset.sessions[0]?.events ?? [];
  const started = events.find((event) => event.eventType === "submission.started");
  const finished = events.find((event) => event.eventType === "submission.finished");
  assert.ok(started, "the started attempt must be recorded");
  assert.ok(finished, "a failed send must still finish the submission");
  assert.ok(finished?.eventType === "submission.finished");
  assert.equal(finished.payload.outcome, "failed");
  assert.equal(finished.payload.deliveryState, "not-submitted");
  assert.notEqual(finished.payload.reasonCode, null);
  assert.equal(finished.payload.duration.unavailableReason, null);
  assert.equal(typeof finished.payload.duration.milliseconds, "number");

  const report = aggregateAudit(dataset);
  assert.equal(report.metrics.submissions, 1);
  assert.equal(report.metrics.submitted, 0);
  assert.equal(report.metrics.failedSubmissions, 1);
  assert.equal(report.quality.issues.length, 0);

  // A restart must not resurrect the finished attempt as an in-flight submission.
  const restarted = createAutomaticPasteWorkflow(workflowRoot, options);
  assert.equal((await restarted.current())?.stage, "active");
  await restarted.closeTelemetry();
});

test("a failed audit write records an audit.gap and disables further recording", async (context) => {
  const directory = await temporaryDirectory(context);
  const auditRoot = join(directory, "telemetry");
  const errors: string[] = [];
  const recorder = await openAutomaticPasteAudit({
    auditRoot,
    workflowRoot: join(directory, "automatic-paste"),
    appVersion: "0.3.0",
    host: "copilot",
    onError: (code) => errors.push(code),
  });
  assert.ok(recorder);
  await recorder.preparationStarted("initial");
  // A non-finite duration is rejected by the audit schema, exercising the write-failure
  // path without a bug in production code that emits a well-formed event.
  await recorder.preparationFailed(Number.NaN, new Error("simulated serialization failure"));
  await recorder.close();

  assert.ok(errors.includes("audit-write-failed"));
  const dataset = await readAuditDirectory(auditRoot);
  const gap = dataset.sessions[0]?.events.find((event) => event.eventType === "audit.gap");
  assert.ok(gap, "a write failure must surface a loss to the dashboard");
  assert.ok(gap?.eventType === "audit.gap");
  assert.equal(gap.payload.reason, "write-failed");
  assert.equal(gap.payload.lostEventCount, null);
});
