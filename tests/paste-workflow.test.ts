import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  AUTOMATIC_PASTE_PROMPT_PREFIX,
  AUTOMATIC_PASTE_MIN_TOKENS,
  createAutomaticPasteWorkflow,
  isAutomaticPaste,
} from "../apps/plugin/dist/paste-workflow.js";
import { countTokens, utf8EstimateTokenizer } from "@context-overflow/core";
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
  assert.equal(isAutomaticPaste(`${AUTOMATIC_PASTE_PROMPT_PREFIX}\n${logs(80)}`), false);
});

test("a large paste is withheld until Continue and only the reduced context is released", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  const result = await workflow.handlePrompt(`Fix this failing test\n\n${source}`);
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected an automatic review.");
  assert.match(result.modifiedPrompt, /AUTOMATIC PASTE REVIEW/);
  assert.match(result.modifiedPrompt, /Evidence sufficiency: \d+%/);
  assert.match(result.modifiedPrompt, /Estimated context: \d+ -> \d+ tokens; reduced by \d+/);
  assert.match(result.modifiedPrompt, /Update evidence or Go ahead with this evidence/);
  assert.doesNotMatch(result.modifiedPrompt, /not ok 421/);
  assert.ok(result.summary.savedTokens > 0);

  const pendingGate = await workflow.writeGate();
  assert.equal(pendingGate?.decision, "deny");

  const continued = await workflow.continueWithPreparedContext();
  assert.ok(continued.prompt.startsWith(AUTOMATIC_PASTE_PROMPT_PREFIX));
  assert.match(continued.prompt, /not ok 421/);
  assert.match(continued.prompt, /RateTable\.cs:87/);
  assert.doesNotMatch(continued.prompt, /ok 200 - /);

  const activeGate = await workflow.writeGate();
  assert.notEqual(activeGate?.decision, "deny");
  await workflow.completeActiveTurn();
  assert.equal(await workflow.writeGate(), null);
});

test("evidence-dense compact logs explain when no safe whole-line reduction is available", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = Array.from({ length: 3 }, (_, index) => JSON.stringify({
    t: `2026-09-15T12:00:0${index}Z`,
    l: "Error",
    x: `System.TimeoutException: Distinct synthetic failure ${index}. ${`frame-${index} `.repeat(1_000)}`,
  })).join("\n");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  const result = await workflow.handlePrompt(`Diagnose this failure\n\n${source}`);
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected an automatic review.");
  assert.equal(result.summary.savedTokens, 0);
  assert.equal(result.summary.savedPercent, 0);
  assert.match(result.modifiedPrompt, /No safe whole-line omission was available/);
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

test("Go ahead with incomplete evidence permits normal actions with an uncertainty caution", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = await readFile("fixtures/ask/missing-the-cause.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  const result = await workflow.handlePrompt(`Fix this failing test\n\n${source}`);
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected an automatic review.");
  assert.equal(result.summary.verdict, "insufficient");

  const continued = await workflow.continueWithPreparedContext();
  assert.match(continued.prompt, /USER APPROVED INCOMPLETE EVIDENCE/);
  const activeGate = await workflow.writeGate();
  assert.equal(activeGate?.decision, "caution");
  assert.match(activeGate?.decision === "caution" ? activeGate.message : "", /explicitly chose to continue/);
});

test("cancelling an automatic paste removes the write gate without releasing content", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  await workflow.handlePrompt(source);
  const cancelled = await workflow.cancel();
  assert.equal(cancelled.stage, "cancelled");
  assert.equal(await workflow.writeGate(), null);
  await assert.rejects(() => workflow.continueWithPreparedContext(), /awaiting a Go ahead decision/);
});
