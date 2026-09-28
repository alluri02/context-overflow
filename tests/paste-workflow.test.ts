import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  AUTOMATIC_PASTE_MIN_TOKENS,
  createAutomaticPasteWorkflow,
  enforceActiveAutomaticWriteGate,
  isAutomaticPaste,
  selectActedSignal,
} from "../apps/plugin/dist/paste-workflow.js";
import { countTokens, utf8EstimateTokenizer } from "@context-overflow/core";
import { FileSystemStore } from "@context-overflow/retrieval";
import { inspectReceipt, type ReceiptSummary } from "@context-overflow/review";
import { temporaryDirectory } from "./cli-helpers.ts";

test("automatic paste detection requires developer evidence plus forty lines or enough estimated tokens", () => {
  const logs = (count: number) =>
    Array.from({ length: count }, (_, index) => `ERROR: Synthetic failure ${index + 1}`).join("\n");
  const largeStructuredLog = Array.from({ length: 3 }, (_, index) => JSON.stringify({
    timestamp: `2026-09-15T12:00:0${index}Z`,
    level: "ERROR",
    message: "x".repeat(16 * 1024),
  })).join("\n");
  const largeCompactExceptionLog = Array.from({ length: 3 }, (_, index) => JSON.stringify({
    t: `2026-09-15T12:00:0${index}Z`,
    l: "Error",
    x: `System.TimeoutException: Synthetic failure ${"at Example.Run(); ".repeat(500)}`,
  })).join("\n");
  const shortStructuredLog = JSON.stringify({ level: "ERROR", message: "Synthetic failure." });
  const prose = "An ordinary narrative sentence about a quiet afternoon. ".repeat(1_000);

  assert.equal(isAutomaticPaste(logs(39)), false);
  assert.equal(isAutomaticPaste(logs(40)), true);
  assert.equal(largeStructuredLog.split("\n").length, 3);
  assert.ok(countTokens(largeStructuredLog, utf8EstimateTokenizer).count >= AUTOMATIC_PASTE_MIN_TOKENS);
  assert.equal(isAutomaticPaste(largeStructuredLog), true);
  assert.equal(largeCompactExceptionLog.split("\n").length, 3);
  assert.ok(countTokens(largeCompactExceptionLog, utf8EstimateTokenizer).count >= AUTOMATIC_PASTE_MIN_TOKENS);
  assert.equal(isAutomaticPaste(largeCompactExceptionLog), true);
  assert.equal(isAutomaticPaste(shortStructuredLog), false);
  assert.ok(countTokens(prose, utf8EstimateTokenizer).count >= AUTOMATIC_PASTE_MIN_TOKENS);
  assert.equal(isAutomaticPaste(prose), false);
  // No prefix exempts a paste from review.
  assert.equal(isAutomaticPaste(`[CONTEXT OVERFLOW - APPROVED PREPARED CONTEXT]\n${logs(80)}`), true);
});

test("a large paste is withheld until Continue and only the reduced context is released", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  const result = await workflow.handlePrompt(`Fix this failing test\n\n${source}`);
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected an automatic review.");
  assert.match(result.modifiedPrompt, /AUTOMATIC PASTE REVIEW/);
  assert.match(result.modifiedPrompt, /Evidence Coverage: \d+(?:\.\d+)?%/);
  assert.match(result.modifiedPrompt, /Estimated context: \d+ -> \d+ tokens; reduced by \d+/);
  assert.match(result.modifiedPrompt, /Wait for the user's decision in the review panel/);
  assert.doesNotMatch(result.modifiedPrompt, /Go ahead with original prompt|Use edited prompt and rescore|Go ahead with edited prompt/);
  assert.doesNotMatch(result.modifiedPrompt, /not ok 421/);
  assert.ok(result.summary.savedTokens > 0);
  assert.equal(result.summary.signals.length, 7);
  assert.ok(result.summary.suggestions.length > 0);

  const pendingGate = await workflow.writeGate();
  assert.equal(pendingGate?.decision, "deny");

  const pending = await workflow.current();
  assert.ok(pending?.schemaVersion === 2 && pending.pipeline !== null);
  const continued = await workflow.continueWithPreparedContext({
    binding: pending.binding,
    projectionDigest: pending.pipeline.projectionDigest,
  });

  test("automatic paste can receive the authorized source root after startup", async (context) => {
    const directory = await temporaryDirectory(context);
    const stateRoot = join(directory, "automatic-paste");
    const workspace = join(directory, "workspace");
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src", "app.ts"), "export const value = 1;\n", "utf8");
    const workflow = createAutomaticPasteWorkflow(stateRoot);
    assert.equal(await workflow.current(), null);
    workflow.setSourceRoot(workspace);
    const log = [
      "Fix this build failure",
      "",
      "src/app.ts(12,3): error TS2322: Type 'string' is not assignable to type 'number'.",
      ...Array.from({ length: 45 }, (_, index) => `PASS unrelated test ${index}`),
    ].join("\n");
    const result = await workflow.handlePrompt(log);
    assert.equal(result.kind, "review");
    const state = await workflow.current();
    assert.ok(state);
    const receipt = await inspectReceipt(
      await FileSystemStore.open(join(stateRoot, "store"), { create: false }),
      state.anchor,
    );
    assert.equal(
      receipt.schemaVersion === 2
        ? receipt.evidenceCoverage.parameters.find(({ id }) =>
          id === "primary_failure_point_resolution")?.status
        : undefined,
      "satisfied",
    );
  });
  assert.equal(continued.prompt, result.summary.suggestedPrompt);
  assert.match(continued.prompt, /not ok 421/);
  assert.match(continued.prompt, /RateTable\.cs:87/);
  assert.doesNotMatch(continued.prompt, /ok 200 - /);
  assert.doesNotMatch(continued.prompt, /Context Overflow v1|Case: blob:|retrieve blob:|transform-\d/);

  const activeGate = await workflow.writeGate();
  const expectedDecision = result.summary.verdict === "sufficient"
    ? "allow"
    : result.summary.verdict === "partial" ? "caution" : "deny";
  assert.equal(activeGate?.decision, expectedDecision);
  await workflow.completeActiveTurn();
  assert.equal(await workflow.writeGate(), null);
});

test("mixed diagnostic and log evidence still reduces exact repetition", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = [
    "Error: expired token",
    "    at authenticate (C:\\workspace\\src\\app.ts:4:9)",
    ...Array.from({ length: 70 }, () => "INFO: heartbeat ok"),
    "exit code: 1",
  ].join("\n");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));

  const result = await workflow.handlePrompt(`Diagnose this failure\n\n${source}`);

  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected an automatic review.");
  assert.ok(result.summary.savedTokens > 0);
  assert.equal(result.summary.signals.find((signal) => signal.id === "CQ-04")?.status, "present");
  assert.equal(result.summary.selectedSignal?.id, "CQ-04");
});

test("automatic paste timing is opt-in and reports one aggregate record", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = await readFile("fixtures/ask/missing-the-cause.tap", "utf8");
  const timings: Array<{ operation: string; totalMs: number; stages: Readonly<Record<string, number>> }> = [];
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"), {
    onTiming: (timing) => timings.push(timing),
  });

  const result = await workflow.handlePrompt(`Diagnose this failure\n\n${source}`);
  assert.equal(result.kind, "review");
  assert.equal(timings.length, 1);
  assert.equal(timings[0]?.operation, "handle-prompt");
  assert.ok((timings[0]?.totalMs ?? -1) >= 0);
  assert.ok(typeof timings[0]?.stages["open-store"] === "number");
  assert.ok(typeof timings[0]?.stages["prepare-context"] === "number");
  assert.ok(typeof timings[0]?.stages["start-review"] === "number");
  assert.ok(typeof timings[0]?.stages["save-state"] === "number");
});

test("additional pasted evidence is added locally and rescored before continuation", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = await readFile("fixtures/ask/missing-the-cause.tap", "utf8");
  const evidence = await readFile("fixtures/intake/stack-trace.txt", "utf8");
  const root = join(directory, "automatic-paste");
  const workflow = createAutomaticPasteWorkflow(root);
  const result = await workflow.handlePrompt(`Diagnose this failure\n\n${source}`);
  assert.equal(result.kind, "review");
  const before = await workflow.current();
  assert.equal(before?.sourceCount, 1);

  const after = await workflow.addEvidence(evidence);
  assert.equal(after.stage, "awaiting-decision");
  assert.equal(after.sourceCount, 2);
  assert.ok(after.lineCount > (before?.lineCount ?? 0));

  const reloaded = createAutomaticPasteWorkflow(root);
  assert.deepEqual(await reloaded.current(), after);
});

test("automatic paste review uses compact evidence gap copy", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = await readFile("fixtures/ask/missing-the-cause.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  const result = await workflow.handlePrompt(`Diagnose this failure\n\n${source}`);
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected an automatic review.");
  assert.ok(result.summary.missing.length > 0);
  assert.ok(result.summary.missing.every((item) => item.length < 160));
  assert.ok(result.summary.missing.some((item) => item.startsWith("Causal evidence - ")));
  assert.ok(result.summary.suggestions.includes("Add missing evidence to the prompt, then rescore."));
  assert.doesNotMatch(result.summary.missing.join("\n"), /Next:/);
});

test("the original prompt and edited prompt choices dispatch their exact selected text", async (context) => {
  const source = await readFile("fixtures/ask/missing-the-cause.tap", "utf8");
  const originalPrompt = `Diagnose this failure\n\n${source}`;

  const originalWorkflow = createAutomaticPasteWorkflow(join(await temporaryDirectory(context), "original"));
  const originalResult = await originalWorkflow.handlePrompt(originalPrompt);
  assert.equal(originalResult.kind, "review");
  const originalPending = await originalWorkflow.current();
  assert.ok(originalPending?.schemaVersion === 2 && originalPending.pipeline !== null);
  let originalSent = "";
  const originalContinuation = await originalWorkflow.continueWithOriginalPrompt(
    { binding: originalPending.binding, projectionDigest: originalPending.pipeline.projectionDigest },
    async (prompt) => { originalSent = prompt; },
  );
  assert.equal(originalContinuation.prompt, originalPrompt);
  assert.equal(originalSent, originalPrompt);

  const editedWorkflow = createAutomaticPasteWorkflow(join(await temporaryDirectory(context), "edited"));
  const editedResult = await editedWorkflow.handlePrompt(originalPrompt);
  assert.equal(editedResult.kind, "review");
  const editedPending = await editedWorkflow.current();
  assert.ok(editedPending?.schemaVersion === 2 && editedPending.pipeline !== null);
  const editedPromptWithoutHostContext = `${editedPending.summary.suggestedPrompt}\n\nAdditional terminal evidence: exit code 1`;
  const editedPrompt = `${editedPromptWithoutHostContext}\n\n<canvas-context>\n- name="closed-terminal" type="terminal" panel="closed"\n</canvas-context>`;
  const rescored = await editedWorkflow.rescoreEditedPrompt(editedPrompt);
  assert.equal(rescored.stage, "awaiting-decision");
  assert.notEqual(rescored.binding.caseHandle, editedPending.binding.caseHandle);
  if (rescored.schemaVersion !== 2 || rescored.pipeline === null) {
    throw new Error("Expected a pipeline-bound rescored state.");
  }
  const projectionDigest = rescored.pipeline.projectionDigest;
  assert.equal(rescored.summary.originalTokens, editedPending.summary.originalTokens);
  assert.equal(rescored.summary.savedTokens,
    Math.max(0, editedPending.summary.originalTokens - rescored.summary.preparedTokens));
  assert.doesNotMatch(rescored.summary.suggestedPrompt, /canvas-context|closed-terminal/);

  let editedSent = "";
  const editedContinuation = await editedWorkflow.continueWithPreparedContext(
    {
      binding: rescored.binding,
      projectionDigest,
      prompt: editedPrompt,
    },
    async (prompt) => { editedSent = prompt; },
  );
  assert.equal(editedContinuation.prompt, editedPromptWithoutHostContext);
  assert.equal(editedSent, editedPromptWithoutHostContext);
});

test("rescoring a generated suggestion does not nest its evidence wrapper", async (context) => {
  const source = await readFile("fixtures/ask/missing-the-cause.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(await temporaryDirectory(context), "stable-rescore"));
  const result = await workflow.handlePrompt(`Diagnose this failure\n\n${source}`);
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected an automatic review.");

  const first = await workflow.rescoreEditedPrompt(result.summary.suggestedPrompt);
  const second = await workflow.rescoreEditedPrompt(first.summary.suggestedPrompt);

  assert.equal(second.summary.suggestedPrompt, first.summary.suggestedPrompt);
  assert.equal(second.summary.preparedTokens, first.summary.preparedTokens);
  assert.equal(second.summary.suggestedPrompt.match(/^Evidence:$/gm)?.length, 1);
});

test("an evidence-dense paste with more than 256 evidence spans is prepared for review", async (context) => {
  const directory = await temporaryDirectory(context);
  const prompt = await readFile("fixtures/demo-1/prompt-node-v8.txt", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "dense"));
  const result = await workflow.handlePrompt(prompt);
  assert.equal(result.kind, "review");
  assert.equal((await workflow.current())?.stage, "awaiting-decision");
});

test("complex CI capture rescoring stays bounded after one pasted trace continuation", async (context) => {
  const directory = await temporaryDirectory(context);
  const prompt = await readFile("fixtures/demo-1/prompt.txt", "utf8");
  const truncatedTrace = await readFile(
    "fixtures/demo-1/truncated-trace.txt",
    "utf8",
  );
  const workflow = createAutomaticPasteWorkflow(join(directory, "demo-1"));
  const initial = await workflow.handlePrompt(prompt);
  assert.equal(initial.kind, "review");
  if (initial.kind !== "review") throw new Error("Expected an automatic review.");

  const pending = await workflow.current();
  assert.ok(pending?.schemaVersion === 2 && pending.pipeline !== null);
  const rescored = await workflow.rescoreEditedPrompt(
    `${initial.summary.suggestedPrompt}\n\n${truncatedTrace}`,
  );

  assert.equal(rescored.stage, "awaiting-decision");
  assert.notEqual(rescored.binding.revision, pending.binding.revision);
  assert.ok(rescored.summary.suggestedPrompt.includes("reservation-service.ts"));
  assert.ok(rescored.summary.suggestedPrompt.includes("runNightlyReservationChecks"));
  assert.ok(rescored.summary.suggestedPrompt.length < 8 * 1024 * 1024);
  assert.ok(rescored.schemaVersion === 2 && rescored.pipeline?.projectionDigest);
});

test("persisted reviews created before prompt previews regenerate on load", async (context) => {
  const directory = await temporaryDirectory(context);
  const root = join(directory, "automatic-paste");
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(root);
  const result = await workflow.handlePrompt(`Fix this failing test\n\n${source}`);
  assert.equal(result.kind, "review");

  const statePath = join(root, "state.json");
  const stored = JSON.parse(await readFile(statePath, "utf8")) as { summary: { suggestedPrompt?: string } };
  delete stored.summary.suggestedPrompt;
  await writeFile(statePath, `${JSON.stringify(stored)}\n`, "utf8");

  const reloaded = createAutomaticPasteWorkflow(root);
  const migrated = await reloaded.current();
  assert.equal(migrated?.summary.suggestedPrompt, result.kind === "review" ? result.summary.suggestedPrompt : "");
  assert.match(await readFile(statePath, "utf8"), /"suggestedPrompt":/);
});

test("Go ahead with insufficient evidence still blocks durable actions", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = await readFile("fixtures/ask/missing-the-cause.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  const result = await workflow.handlePrompt(`Fix this failing test\n\n${source}`);
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected an automatic review.");
  assert.equal(result.summary.verdict, "insufficient");

  const pending = await workflow.current();
  assert.ok(pending?.schemaVersion === 2 && pending.pipeline !== null);
  const continued = await workflow.continueWithPreparedContext({
    binding: pending.binding,
    projectionDigest: pending.pipeline.projectionDigest,
  });
  assert.doesNotMatch(continued.prompt, /Evidence status:/);
  assert.doesNotMatch(continued.prompt, /Do not infer facts absent from the supplied evidence/);
  const activeGate = await workflow.writeGate();
  assert.equal(activeGate?.decision, "deny");
  assert.match(activeGate?.decision === "deny" ? activeGate.message : "", /blocked this file or repository change/);
});

test("active automatic write gate denies invalid and insufficient, cautions partial, and allows sufficient", () => {
  assert.equal(enforceActiveAutomaticWriteGate({ percent: 0, verdict: "invalid" }).decision, "deny");
  assert.equal(enforceActiveAutomaticWriteGate({ percent: 42, verdict: "insufficient" }).decision, "deny");
  assert.equal(enforceActiveAutomaticWriteGate({ percent: 72.5, verdict: "partial" }).decision, "caution");
  assert.deepEqual(
    enforceActiveAutomaticWriteGate({ percent: 95, verdict: "sufficient" }),
    { decision: "allow" },
  );
});

test("pipeline selected action uses the v2 blocking verdict instead of the advisory read gate", () => {
  const signals = [
    { id: "CQ-06", label: "Specific missing facts", status: "present", finding: "Evidence is missing.", nextAction: null },
    { id: "CQ-03", label: "Completeness", status: "absent", finding: "The record is incomplete.", nextAction: null },
  ];
  const selected = selectActedSignal({
    schemaVersion: 2,
    signals: { signals },
    warningCounts: {},
    evidenceCoverage: { action: "block", verdict: "insufficient" },
    gate: { decision: "proceed" },
  } as unknown as ReceiptSummary);
  assert.equal(selected?.id, "CQ-06");

  const legacy = selectActedSignal({
    schemaVersion: 1,
    signals: { signals },
    warningCounts: {},
    gate: { decision: "gather-more-evidence" },
  } as unknown as ReceiptSummary);
  assert.equal(legacy?.id, "CQ-06");
});

test("cancelling an automatic paste removes the write gate without releasing content", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  await workflow.handlePrompt(source);
  const cancelled = await workflow.cancel();
  assert.equal(cancelled.stage, "cancelled");
  assert.equal(await workflow.writeGate(), null);
  const pending = await workflow.current();
  if (pending === null || pending.schemaVersion !== 2 || pending.pipeline === null) {
    throw new Error("Expected a pipeline-bound automatic paste state.");
  }
  const binding = pending.binding;
  const projectionDigest = pending.pipeline.projectionDigest;
  await assert.rejects(() => workflow.continueWithPreparedContext({
    binding,
    projectionDigest,
  }), /awaiting a Go ahead decision/);
});
