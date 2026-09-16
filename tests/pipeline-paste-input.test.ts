import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { countTokens, hashText, utf8EstimateTokenizer } from "@context-overflow/core";
import { loadPreparedContext } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import {
  AUTOMATIC_PASTE_MIN_TOKENS,
  createAutomaticPasteWorkflow,
  isAutomaticPaste,
} from "../apps/plugin/dist/paste-workflow.js";
import { expandCopilotPastedTextPrompt } from "../apps/plugin/dist/paste-attachment.js";
import { temporaryDirectory } from "./cli-helpers.ts";

function diagnosticLines(count: number, separator: string, label = "Synthetic failure"): string {
  return Array.from({ length: count }, (_, index) => `ERROR: ${label} ${index + 1}`).join(separator);
}

async function capturedArtifact(root: string, caseHandle: string) {
  const store = await FileSystemStore.open(join(root, "store"), { create: false });
  const preparation = await loadPreparedContext(store, caseHandle);
  const artifact = preparation.root.intake.sources[0]?.artifact;
  assert.ok(artifact);
  return artifact;
}

async function capturePrompt(context: TestContext, prompt: string) {
  const directory = await temporaryDirectory(context);
  const root = join(directory, "automatic-paste");
  const workflow = createAutomaticPasteWorkflow(root);
  const result = await workflow.handlePrompt(prompt);
  assert.equal(result.kind, "review");
  const state = await workflow.current();
  assert.ok(state);
  return capturedArtifact(root, state.binding.caseHandle);
}

test("automatic interception uses physical lines without normalizing their separators", () => {
  for (const separator of ["\n", "\r\n", "\r"]) {
    const prompt = (count: number) => `Diagnose this failure${separator}${separator}${diagnosticLines(count, separator)}`;
    assert.equal(isAutomaticPaste(prompt(39)), false);
    assert.equal(isAutomaticPaste(prompt(40)), true);
    assert.equal(isAutomaticPaste(prompt(41)), true);
  }
});

test("automatic interception still recognizes large byte payloads with few lines, mixed evidence, and not prose", () => {
  const largeStructuredLog = Array.from({ length: 3 }, (_, index) => JSON.stringify({
    timestamp: `2026-09-15T12:00:0${index}Z`,
    level: "ERROR",
    message: "x".repeat(16 * 1024),
  })).join("\r");
  assert.ok(countTokens(largeStructuredLog, utf8EstimateTokenizer).count >= AUTOMATIC_PASTE_MIN_TOKENS);
  assert.equal(isAutomaticPaste(largeStructuredLog), true);

  const mixedEvidence = [
    "Error: expired token",
    "    at authenticate (C:\\workspace\\src\\app.ts:4:9)",
    ...Array.from({ length: 70 }, () => "INFO: heartbeat ok"),
    "exit code: 1",
  ].join("\r\n");
  assert.equal(isAutomaticPaste(mixedEvidence), true);

  const prose = "An ordinary narrative sentence about a quiet afternoon. ".repeat(1_000);
  assert.ok(countTokens(prose, utf8EstimateTokenizer).count >= AUTOMATIC_PASTE_MIN_TOKENS);
  assert.equal(isAutomaticPaste(prose), false);
});

test("captured automatic sources preserve LF, CRLF, CR, BOM, and Unicode bytes", async (context) => {
  const variants = [
    { label: "LF", content: diagnosticLines(40, "\n") },
    { label: "CRLF", content: diagnosticLines(40, "\r\n") },
    { label: "CR", content: diagnosticLines(40, "\r") },
    { label: "BOM", content: `\ufeff${diagnosticLines(40, "\n")}` },
    { label: "Unicode", content: diagnosticLines(40, "\r\n", "Δ failure 🚀") },
  ];

  for (const variant of variants) {
    const separator = variant.content.includes("\r\n") ? "\r\n" : variant.content.includes("\r") ? "\r" : "\n";
    const artifact = await capturePrompt(
      context,
      `Diagnose this failure${separator}${separator}${variant.content}`,
    );
    assert.equal(artifact.content, variant.content, variant.label);
    assert.equal(artifact.hash, hashText(variant.content), variant.label);
    assert.equal(artifact.byteLength, Buffer.byteLength(variant.content, "utf8"), variant.label);
    assert.deepEqual(Buffer.from(artifact.content, "utf8"), Buffer.from(variant.content, "utf8"), variant.label);
  }
});

test("ambiguous task splitting retains an early failure and constraints after a later blank line", async (context) => {
  const prompt = [
    "Diagnose this failure",
    "ERROR: early failure",
    "    at Example.run (C:\\workspace\\src\\app.ts:1)",
    ...Array.from({ length: 38 }, () => "INFO: retained diagnostic context"),
    "",
    "Constraint: preserve this exact suffix.",
  ].join("\r\n");
  const artifact = await capturePrompt(context, prompt);
  assert.equal(artifact.content, prompt.slice("Diagnose this failure\r\n".length));

  const evidenceFirst = [
    "Fix: expected 1 but received 2",
    ...Array.from({ length: 39 }, () => "ERROR: retained diagnostic context"),
    "",
    "Constraint: preserve this exact suffix.",
  ].join("\r\n");
  const evidenceArtifact = await capturePrompt(context, evidenceFirst);
  assert.equal(evidenceArtifact.content, evidenceFirst);
});

test("an explicit task separator preserves evidence and later constraints byte-for-byte", async (context) => {
  const content = [
    "ERROR: early failure",
    "    at Example.run (C:\\workspace\\src\\app.ts:1)",
    ...Array.from({ length: 38 }, () => "INFO: retained diagnostic context"),
    "",
    "Constraint: preserve this exact suffix.",
  ].join("\r\n");
  const artifact = await capturePrompt(context, `Diagnose this failure\r\n\r\n${content}`);
  assert.equal(artifact.content, content);
  assert.equal(artifact.hash, hashText(content));
});

test("automatic workflow remains pass-through below the trigger threshold", async (context) => {
  const directory = await temporaryDirectory(context);
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  const prompt = `Diagnose this failure\n\n${diagnosticLines(39, "\n")}`;
  assert.equal(isAutomaticPaste(prompt), false);
  assert.deepEqual(await workflow.handlePrompt(prompt), { kind: "pass" });
});

test("authorized Copilot attachment expansion preserves original encoded bytes", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const attachmentDirectory = join(copilotHome, "workspaces", "copilot-session", "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-64f568b3-c362-4b3c-983a-73f03b4b7964.txt");
  const content = `\ufeff${diagnosticLines(40, "\r\n", "Δ failure 🚀")}`;
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, Buffer.from(content, "utf8"));

  const expanded = await expandCopilotPastedTextPrompt(
    [
      "Diagnose this failure",
      "",
      `Attached file: 40 lines (${attachmentPath})`,
      "",
      "<canvas-context>",
      "- host-only context",
      "</canvas-context>",
    ].join("\r\n"),
    "extension-session",
    { copilotHome },
  );
  assert.ok(expanded);
  assert.ok(expanded.prompt.endsWith(content));
  const artifact = await capturePrompt(context, expanded.prompt);
  assert.equal(artifact.content, content);
  assert.equal(artifact.hash, hashText(content));
});
