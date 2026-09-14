import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  expandCopilotPastedTextPrompt,
  hasCopilotPastedTextReference,
} from "../apps/plugin/dist/paste-attachment.js";
import { temporaryDirectory } from "./cli-helpers.ts";

test("Copilot pasted-text attachments expand only from the current session directory", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const sessionId = "session-a";
  const attachmentDirectory = join(copilotHome, "workspaces", sessionId, "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-64f568b3-c362-4b3c-983a-73f03b4b7964.txt");
  const content = Array.from({ length: 40 }, (_, index) => `ERROR: Synthetic failure ${index + 1}`).join("\n");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, content, "utf8");
  const prompt = [
    "Fix this failing test",
    "",
    `Attached file: 40 lines (${attachmentPath})`,
    "",
    "<canvas-context>",
    "- synthetic host context",
    "</canvas-context>",
  ].join("\n");

  assert.equal(hasCopilotPastedTextReference(prompt), true);
  const expanded = await expandCopilotPastedTextPrompt(prompt, sessionId, { copilotHome });
  assert.notEqual(expanded, null);
  assert.equal(expanded?.sourceCount, 1);
  assert.equal(expanded?.lineCount, 40);
  assert.ok(expanded?.prompt.startsWith("Fix this failing test\n\nERROR:"));
  assert.doesNotMatch(expanded?.prompt ?? "", /pasted-text-|canvas-context/);
  assert.equal(hasCopilotPastedTextReference(`Attached file: notes (${join(attachmentDirectory, "notes.txt")})`), false);

  await assert.rejects(
    () => expandCopilotPastedTextPrompt(prompt, "session-b", { copilotHome }),
    /does not belong to the current Copilot session/,
  );
});

test("Copilot pasted-text attachments also expand from the shared attachment directory", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const attachmentDirectory = join(copilotHome, "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-9b0c1f2d-4e5a-4b6c-8d7e-0f1a2b3c4d5e.txt");
  const content = Array.from({ length: 40 }, (_, index) => `ERROR: Shared failure ${index + 1}`).join("\n");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, content, "utf8");
  const prompt = ["Diagnose this build break", "", `Attached file: 40 lines (${attachmentPath})`].join("\n");

  const expanded = await expandCopilotPastedTextPrompt(prompt, "session-a", { copilotHome });
  assert.equal(expanded?.sourceCount, 1);
  assert.equal(expanded?.lineCount, 40);
  assert.ok(expanded?.prompt.startsWith("Diagnose this build break\n\nERROR: Shared failure 1"));

  const outside = join(copilotHome, "secrets");
  await mkdir(outside, { recursive: true });
  const foreign = join(outside, "pasted-text-9b0c1f2d-4e5a-4b6c-8d7e-0f1a2b3c4d5f.txt");
  await writeFile(foreign, content, "utf8");
  await assert.rejects(
    () => expandCopilotPastedTextPrompt(`Attached file: 40 lines (${foreign})`, "session-a", { copilotHome }),
    /does not belong to the current Copilot session/,
  );
});
