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

const body = (label: string) =>
  Array.from({ length: 40 }, (_, index) => `ERROR: ${label} failure ${index + 1}`).join("\n");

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

// Copilot Desktop places the reference wherever the caret was. These shapes come from real
// prompts: typed text before or after it, with or without whitespace at the junction.
test("pasted-text references expand wherever Copilot places them on a line", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const attachmentDirectory = join(copilotHome, "workspaces", "session-a", "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-3c9e7d52-0b1a-4f6e-9d2c-8a7b6c5d4e3f.txt");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, body("Inline"), "utf8");
  const reference = `Attached file: 40 lines (${attachmentPath})`;

  for (const [prompt, request] of [
    [`explain what this workflow does ${reference}`, "explain what this workflow does"],
    [`what happens in this script${reference}`, "what happens in this script"],
    [`${reference} test.rb file`, "test.rb file"],
    [`${reference}why does this fail`, "why does this fail"],
    [`Diagnose ${reference} and keep the fix small`, "Diagnose and keep the fix small"],
    [`${reference} why does total() fail (again)?`, "why does total() fail (again)?"],
    [`Look at this:\r\nFix it${reference}now\r\nthanks`, "Look at this:\r\nFix it now\r\nthanks"],
  ] as const) {
    assert.equal(hasCopilotPastedTextReference(prompt), true, prompt);
    const expanded = await expandCopilotPastedTextPrompt(prompt, "session-a", { copilotHome });
    assert.equal(expanded?.sourceCount, 1, prompt);
    assert.equal(expanded?.request, request);
    assert.equal(expanded?.prompt, `${request}\n\n${body("Inline")}`);
  }
});

test("inline references tolerate spaces and parentheses in paths and can share a line", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "Jane Doe (Work)", ".copilot");
  const attachmentDirectory = join(copilotHome, "workspaces", "session-a", "attachments");
  const first = join(attachmentDirectory, "pasted-text-aaaaaaaa-1111-4222-8333-444444444444.txt");
  const second = join(attachmentDirectory, "pasted-text-bbbbbbbb-5555-4666-8777-888888888888.txt");
  const notes = join(attachmentDirectory, "0f1e2d3c-4b5a-4978-8a9b-0c1d2e3f4a5b-notes.md");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(first, body("First"), "utf8");
  await writeFile(second, body("Second"), "utf8");

  const both = await expandCopilotPastedTextPrompt(
    `compare Attached file: 40 lines (${first}) with Attached file: 40 lines (${second})`,
    "session-a",
    { copilotHome },
  );
  assert.equal(both?.sourceCount, 2);
  assert.equal(both?.request, "compare with");
  assert.equal(both?.prompt, `compare with\n\n${body("First")}\n\n${body("Second")}`);

  // An ordinary attachment earlier on the line must not become the start of the pasted-text path.
  const mixed = await expandCopilotPastedTextPrompt(
    `Attached file: notes.md (${notes}) and Attached file: 40 lines (${first})`,
    "session-a",
    { copilotHome },
  );
  assert.equal(mixed?.sourceCount, 1);
  assert.equal(mixed?.request, `Attached file: notes.md (${notes}) and`);
});

test("ordinary attachments, pathless labels, and bare mentions are not pasted-text references", async (context) => {
  const attachments = join(await temporaryDirectory(context), "copilot-home", "attachments");
  for (const prompt of [
    `Attached file: readme.md (${join(attachments, "a6a9e33f-c258-4e5a-894b-4a19629e5b33-readme.md")})we were reading this`,
    "Attached file: Backport to enterprise-x.y-release (staging)",
    "Attached file: Plain textare these packages untouched",
    `what was in ${join(attachments, "pasted-text-64f568b3-c362-4b3c-983a-73f03b4b7964.txt")} again?`,
  ]) {
    assert.equal(hasCopilotPastedTextReference(prompt), false, prompt);
    assert.equal(await expandCopilotPastedTextPrompt(prompt, "session-a"), null, prompt);
  }
});

test("a pasted-text reference in an unrecognized shape is withheld instead of passing through", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const attachmentDirectory = join(copilotHome, "workspaces", "session-a", "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-64f568b3-c362-4b3c-983a-73f03b4b7964.txt");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, body("Drifted"), "utf8");

  for (const prompt of [
    `Diagnose this Attached file: 40 lines [${attachmentPath}]`,
    `Attached file: 40 lines (${attachmentPath}`,
    `Attached file: 40 lines (${attachmentPath}, 2 KB)`,
    "Attached file: 40 lines (attachments/pasted-text-64f568b3-c362-4b3c-983a-73f03b4b7964.txt)",
    `Attached file: 40 lines (${attachmentPath}) and Attached file: 40 lines [${attachmentPath}]`,
  ]) {
    await assert.rejects(
      () => expandCopilotPastedTextPrompt(prompt, "session-a", { copilotHome }),
      /not in a recognized format/,
      prompt,
    );
  }
});
