import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  expandCopilotPastedTextPrompt,
  hasCopilotPastedTextReference,
  stripCopilotHostContext,
} from "../apps/plugin/dist/paste-attachment.js";
import { temporaryDirectory } from "./cli-helpers.ts";

const body = (label: string, count = 40) =>
  Array.from({ length: count }, (_, index) => `ERROR: ${label} failure ${index + 1}`).join("\n");

test("host canvas annotations are removed without changing surrounding prompt text", () => {
  const prompt = [
    "Diagnose this failure",
    "",
    "ERROR: the task failed",
    "<canvas-context>",
    "- name=\"closed-terminal\" type=\"terminal\" panel=\"closed\"",
    "</canvas-context>",
  ].join("\n");
  assert.equal(stripCopilotHostContext(prompt), "Diagnose this failure\n\nERROR: the task failed");
});

test("Copilot pasted-text attachments expand from a session workspace directory", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const attachmentDirectory = join(copilotHome, "workspaces", "session-a", "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-64f568b3-c362-4b3c-983a-73f03b4b7964.txt");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, body("Synthetic"), "utf8");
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
  const expanded = await expandCopilotPastedTextPrompt(prompt, "session-a", { copilotHome });
  assert.equal(expanded?.sourceCount, 1);
  assert.equal(expanded?.lineCount, 40);
  assert.ok(expanded?.prompt.startsWith("Fix this failing test\n\nERROR:"));
  assert.doesNotMatch(expanded?.prompt ?? "", /pasted-text-|canvas-context/);
  assert.equal(hasCopilotPastedTextReference(`Attached file: notes (${join(attachmentDirectory, "notes.txt")})`), false);
});

test("Desktop one-line pasted-text references preserve the trailing user request", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot home");
  const attachmentDirectory = join(copilotHome, "workspaces", "0c48e012-61ed-48a1-bff5-3857b50ed04b", "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-0bff4ff3-d85f-4b37-93f4-62d271d1fa2a.txt");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, body("Desktop", 520), "utf8");
  const prompt = `<copilot-ref kind="mcp" target-id="context-overflow" label="/context-overflow" /> Attached file: 521 lines (${attachmentPath}) diagnose this`;

  assert.equal(hasCopilotPastedTextReference(prompt), true);
  const expanded = await expandCopilotPastedTextPrompt(prompt, "extension-session", { copilotHome });
  assert.equal(expanded?.request, "diagnose this");
  assert.equal(expanded?.lineCount, 520);
  assert.ok(expanded?.prompt.startsWith("diagnose this\n\nERROR: Desktop failure 1"));
  assert.doesNotMatch(expanded?.prompt ?? "", /copilot-ref|Attached file:|pasted-text-/i);
});

test("descriptor detection rejects unrelated prose, non-pasted files, URLs, and trailing parentheses", async (context) => {
  const directory = await temporaryDirectory(context);
  const attachmentDirectory = join(directory, "copilot-home", "workspaces", "session-a", "attachments");
  const pastedPath = join(attachmentDirectory, "pasted-text-64f568b3-c362-4b3c-983a-73f03b4b7964.txt");
  const ordinaryPath = join(attachmentDirectory, "diagnostics.txt");

  assert.equal(hasCopilotPastedTextReference(`Attached file: 40 lines (${ordinaryPath})`), false);
  assert.equal(
    hasCopilotPastedTextReference(`The report says Attached file: 40 lines (${pastedPath}) but is only prose.`),
    false,
  );
  assert.equal(
    hasCopilotPastedTextReference(`Attached file: 40 lines (${pastedPath})) diagnose this`),
    false,
  );
  assert.equal(
    hasCopilotPastedTextReference("Attached file: 40 lines (https://example.test/pasted-text-64f568b3-c362-4b3c-983a-73f03b4b7964.txt) diagnose this"),
    false,
  );
});

// Copilot names the workspace attachment directory with its own session identifier, while an
// extension is handed the project session identifier. Requiring the two to match withheld
// every real paste.
test("expansion does not require the attachment directory to match the extension's session id", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const attachmentDirectory = join(copilotHome, "workspaces", "09688928-0cb8-425f-b16b-2ac26511269e", "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-e249a934-bc12-49c3-ae30-c39510e39a56.txt");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, body("Mismatched"), "utf8");
  const prompt = `Diagnose this\n\nAttached file: 40 lines (${attachmentPath})`;

  const expanded = await expandCopilotPastedTextPrompt(prompt, "8266f48b-f739-4de8-866f-8d661a3b6be7", { copilotHome });
  assert.equal(expanded?.sourceCount, 1);
  assert.equal(expanded?.lineCount, 40);
  assert.ok(expanded?.prompt.startsWith("Diagnose this\n\nERROR: Mismatched failure 1"));
});

test("Copilot pasted-text attachments also expand from the shared attachment directory", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const attachmentDirectory = join(copilotHome, "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-9b0c1f2d-4e5a-4b6c-8d7e-0f1a2b3c4d5e.txt");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, body("Shared"), "utf8");
  const prompt = `Diagnose this build break\n\nAttached file: 40 lines (${attachmentPath})`;

  const expanded = await expandCopilotPastedTextPrompt(prompt, "session-a", { copilotHome });
  assert.equal(expanded?.sourceCount, 1);
  assert.ok(expanded?.prompt.startsWith("Diagnose this build break\n\nERROR: Shared failure 1"));
});

test("expansion removes app-injected workspace context from the user request and token input", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const attachmentDirectory = join(copilotHome, "workspaces", "session-a", "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-11111111-2222-3333-4444-555555555555.txt");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, body("Envelope"), "utf8");
  const prompt = [
    "<current_datetime>2026-09-16T21:17:21.503+05:30</current_datetime>",
    "<copilot_tauri_workspace>",
    "workspace_path: C:\\private\\worktree",
    "</copilot_tauri_workspace>",
    "<copilot_working_context>",
    "current_working_directory: C:\\private\\worktree",
    "</copilot_working_context>",
    "<copilot_artifacts>",
    "artifacts_dir: C:\\private\\artifacts",
    "</copilot_artifacts>",
    "<branch_rename_request>",
    "Rename before editing.",
    "</branch_rename_request>",
    "Diagnose this failure.",
    "",
    `Attached file: 40 lines (${attachmentPath})`,
    "",
    "<tagged_files>",
    `* ${attachmentPath} (40 lines)`,
    "</tagged_files>",
  ].join("\n");

  const expanded = await expandCopilotPastedTextPrompt(prompt, "session-a", { copilotHome });
  assert.equal(expanded?.prompt, `Diagnose this failure.\n\n${body("Envelope")}`);
  assert.equal(expanded?.lineCount, 40);
  assert.doesNotMatch(expanded?.prompt ?? "", /private|copilot_|branch_rename|tagged_files/i);
});

test("expansion stays inside Copilot's attachment directories and refuses mixed roots", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const shared = join(copilotHome, "attachments");
  const workspace = join(copilotHome, "workspaces", "session-a", "attachments");
  for (const target of [shared, workspace]) await mkdir(target, { recursive: true });
  const sharedFile = join(shared, "pasted-text-9b0c1f2d-4e5a-4b6c-8d7e-0f1a2b3c4d5e.txt");
  const workspaceFile = join(workspace, "pasted-text-64f568b3-c362-4b3c-983a-73f03b4b7964.txt");
  await writeFile(sharedFile, body("Shared"), "utf8");
  await writeFile(workspaceFile, body("Workspace"), "utf8");

  for (const outside of [
    join(copilotHome, "secrets", "pasted-text-11111111-2222-3333-4444-555555555555.txt"),
    join(copilotHome, "workspaces", "session-a", "pasted-text-11111111-2222-3333-4444-555555555555.txt"),
    join(workspace, "nested", "pasted-text-11111111-2222-3333-4444-555555555555.txt"),
    join(directory, "elsewhere", "attachments", "pasted-text-11111111-2222-3333-4444-555555555555.txt"),
  ]) {
    await assert.rejects(
      () => expandCopilotPastedTextPrompt(`Attached file: 40 lines (${outside})`, "session-a", { copilotHome }),
      /not in a Copilot attachment directory/,
    );
  }

  await assert.rejects(
    () => expandCopilotPastedTextPrompt(
      [`Attached file: 40 lines (${sharedFile})`, `Attached file: 40 lines (${workspaceFile})`].join("\n"),
      "session-a",
      { copilotHome },
    ),
    /span more than one Copilot attachment directory/,
  );

  await assert.rejects(
    () => expandCopilotPastedTextPrompt(`Attached file: 40 lines (${sharedFile})`, "../escape", { copilotHome }),
    /session identifier is not safe/,
  );
});
