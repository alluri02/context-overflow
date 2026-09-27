import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createAutomaticPasteWorkflow } from "../apps/plugin/dist/paste-workflow.js";
import type { AutomaticPasteAttachment, AutomaticPasteState } from "../apps/plugin/dist/paste-workflow.js";
import { temporaryDirectory } from "./cli-helpers.ts";

const fixture = "fixtures/pipeline-pivot/unit-test-noise";
const task = "Fix the failing total unit tests. Keep the public function signature unchanged.";

function continueRequest(state: AutomaticPasteState | null, extra: Record<string, unknown> = {}) {
  assert.ok(state?.schemaVersion === 2 && state.pipeline !== null);
  return { binding: state.binding, projectionDigest: state.pipeline.projectionDigest, ...extra };
}

async function reviewedWorkflow(context: Parameters<typeof temporaryDirectory>[0]) {
  const directory = await temporaryDirectory(context);
  const root = join(directory, "automatic-paste");
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(root);
  assert.equal((await workflow.handlePrompt(`Fix this failing test\n\n${source}`)).kind, "review");
  return { root, source, workflow };
}

async function workspaceScenario(context: Parameters<typeof temporaryDirectory>[0]) {
  const directory = await temporaryDirectory(context);
  const root = join(directory, "automatic-paste");
  const workspace = join(directory, "project workspace");
  await mkdir(join(workspace, "src"), { recursive: true });
  await mkdir(join(workspace, "logs"), { recursive: true });
  await mkdir(join(workspace, "node_modules", "dependency"), { recursive: true });
  const [tap, implementation, testSource] = await Promise.all([
    readFile(`${fixture}/test-output.tap`, "utf8"),
    readFile(`${fixture}/total.ts`, "utf8"),
    readFile(`${fixture}/total.test.ts`, "utf8"),
  ]);
  await writeFile(join(workspace, "src", "total.ts"), implementation, "utf8");
  await writeFile(join(workspace, "src", "total.test.ts"), testSource, "utf8");
  await writeFile(join(workspace, "logs", "ci.log"), tap, "utf8");
  await writeFile(join(workspace, "node_modules", "dependency", "total.ts"), implementation, "utf8");
  const workflow = createAutomaticPasteWorkflow(root, { sourceRoot: workspace });
  assert.equal((await workflow.handlePrompt(`${task}\n\n${tap}`)).kind, "review");
  return { root, workspace, tap, workflow };
}

test("an approved dispatch releases only its exact prompt and later pastes are reviewed again", async (context) => {
  const { source, workflow } = await reviewedWorkflow(context);
  let sent = "";
  await workflow.continueWithPreparedContext(continueRequest(await workflow.current()), async (prompt) => {
    sent = prompt;
  });
  assert.ok(sent.length > 0);

  // Neither a marker prefix nor the active stage itself releases any other text.
  assert.equal(await workflow.admitsDispatchedPrompt(`[CONTEXT OVERFLOW - APPROVED PREPARED CONTEXT]\n${source}`), false);
  assert.equal(await workflow.admitsDispatchedPrompt(`${sent}\nand one more thing`), false);
  // The host may re-deliver the approved send with host context and different line endings.
  const redelivered = `<current_datetime>2026-09-27T22:00:00Z</current_datetime>\n${sent.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n")}`;
  assert.equal(await workflow.admitsDispatchedPrompt(redelivered), true);
  assert.deepEqual(await workflow.handlePrompt(sent), { kind: "pass" });
  assert.deepEqual(await workflow.handlePrompt("A short follow-up question?"), { kind: "pass" });

  const later = await workflow.handlePrompt(`Diagnose this failure\n\n${source}`);
  assert.equal(later.kind, "review");
  assert.equal((await workflow.current())?.stage, "awaiting-decision");
  assert.equal(await workflow.admitsDispatchedPrompt(sent), false);
});

test("completing the approved turn ends the dispatch and its prompt is no longer released", async (context) => {
  const { workflow } = await reviewedWorkflow(context);
  let sent = "";
  await workflow.continueWithPreparedContext(continueRequest(await workflow.current()), async (prompt) => {
    sent = prompt;
  });

  assert.equal(await workflow.admitsDispatchedPrompt(sent), true);
  assert.equal(await workflow.completeActiveTurn(), true);
  const completed = await workflow.current();
  assert.equal(completed?.stage, "completed");
  assert.equal(completed?.schemaVersion === 2 ? completed.dispatch : "legacy", undefined);
  assert.equal(await workflow.admitsDispatchedPrompt(sent), false);
  assert.equal(await workflow.completeActiveTurn(), false);
});

test("a second pasted-text capture while the review waits is renumbered instead of rejected", async (context) => {
  const directory = await temporaryDirectory(context);
  const source = await readFile("fixtures/ask/full-test-run.tap", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  const capture = (content: string) => ({
    request: "Fix this failing test",
    sources: [{ id: "chat-paste-attachment-1", name: "pasted-text", content }],
  });
  assert.equal((await workflow.handlePrompt(`Fix this failing test\n\n${source}`, capture(source))).kind, "review");

  const followUp = `${source}\nnot ok 999 - a later rerun failed the same way`;
  const added = await workflow.handlePrompt(`Fix this failing test\n\n${followUp}`, capture(followUp));
  assert.equal(added.kind, "review");
  assert.equal((await workflow.current())?.sourceCount, 2);
});

test("files picked from the workspace attach sources, inline logs and travel with the approved send", async (context) => {
  const { workspace, tap, workflow } = await workspaceScenario(context);

  const matches = await workflow.listWorkspaceFiles("total");
  assert.deepEqual(matches.files.map(({ path }) => path).sort(), ["src/total.test.ts", "src/total.ts"]);
  assert.ok(matches.files.every(({ attachable }) => attachable));
  const everything = await workflow.listWorkspaceFiles();
  assert.ok(everything.files.some(({ path, attachable }) => path === "logs/ci.log" && !attachable));
  assert.ok(!everything.files.some(({ path }) => path.startsWith("node_modules/")));

  const selection = await workflow.selectWorkspaceFiles(["src/total.ts", "logs/ci.log"]);
  assert.deepEqual(selection.attached, [{ path: "src/total.ts", lines: 3 }]);
  assert.deepEqual(selection.inline, [{ path: "logs/ci.log", content: tap }]);
  await assert.rejects(workflow.selectWorkspaceFiles(["../outside.ts"]), /inside this session's workspace/);

  const pending = await workflow.current();
  assert.ok(pending !== null);
  await assert.rejects(
    workflow.rescoreEditedPrompt(pending.summary.suggestedPrompt, ["logs/ci.log"]),
    /cannot be attached/,
  );
  const rescored = await workflow.rescoreEditedPrompt(pending.summary.suggestedPrompt, ["src/total.ts"]);
  assert.equal(rescored.sourceCount, 2);
  assert.doesNotMatch(rescored.summary.suggestedPrompt, /return prices\.reduce|pasted copy omitted/);
  assert.match(rescored.summary.suggestedPrompt, /not ok 121 - total adds positive prices/);
  assert.deepEqual(
    rescored.schemaVersion === 2 ? rescored.inScopeFiles?.map(({ displayName, origin }) => ({ displayName, origin })) : null,
    [{ displayName: "src/total.ts", origin: "canvas" }],
  );

  const sends: Array<{ prompt: string; attachments: readonly AutomaticPasteAttachment[] }> = [];
  await assert.rejects(
    workflow.continueWithPreparedContext(continueRequest(rescored, { attachments: ["logs/ci.log"] }), async (prompt, attachments) => {
      sends.push({ prompt, attachments });
    }),
    /cannot be attached/,
  );
  assert.equal(sends.length, 0);
  assert.equal((await workflow.current())?.stage, "awaiting-decision");

  await workflow.continueWithPreparedContext(
    continueRequest(rescored, { attachments: ["src/total.ts", "src\\total.ts"] }),
    async (prompt, attachments) => { sends.push({ prompt, attachments }); },
  );
  assert.equal(sends.length, 1);
  assert.equal(sends[0]?.prompt, rescored.summary.suggestedPrompt);
  assert.deepEqual(sends[0]?.attachments, [{
    type: "file",
    path: await realpath(join(workspace, "src", "total.ts")),
    displayName: "src/total.ts",
  }]);
});

test("the panel restores only current attachments and the workspace after a restart", async (context) => {
  const { root, workspace, workflow } = await workspaceScenario(context);
  const pending = await workflow.current();
  assert.ok(pending !== null);
  const both = await workflow.rescoreEditedPrompt(pending.summary.suggestedPrompt, ["src/total.ts", "src/total.test.ts"]);
  assert.deepEqual(both.schemaVersion === 2 ? both.canvasAttachments?.map(({ path }) => path) : null, [
    "src/total.ts",
    "src/total.test.ts",
  ]);
  const one = await workflow.rescoreEditedPrompt(both.summary.suggestedPrompt, ["src/total.ts"]);
  assert.equal(one.sourceCount, 2);
  assert.deepEqual(one.schemaVersion === 2 ? one.canvasAttachments : null, [{ path: "src/total.ts", lines: 3 }]);
  const none = await workflow.rescoreEditedPrompt(one.summary.suggestedPrompt);
  assert.equal(none.schemaVersion === 2 ? none.canvasAttachments : "legacy", undefined);
  assert.equal(none.sourceCount, 1);

  // A restarted extension creates the workflow before any prompt reports the workspace.
  const restarted = createAutomaticPasteWorkflow(root);
  assert.ok((await restarted.listWorkspaceFiles("total")).files.some(({ path }) => path === "src/total.ts"));
  const current = await restarted.current();
  const sent: string[][] = [];
  await restarted.continueWithPreparedContext(
    continueRequest(current, { attachments: ["src/total.ts"] }),
    async (_prompt, attachments) => { sent.push(attachments.map(({ displayName }) => displayName)); },
  );
  assert.deepEqual(sent, [["src/total.ts"]]);
  // The prompt hook's live workspace still takes over without a "workspace changed" error.
  restarted.setSourceRoot(workspace);
});

test("withheld pasted-text attachment names survive a workflow restart", async (context) => {
  const { root, workflow } = await reviewedWorkflow(context);
  const name = "pasted-text-9b0c1f2d-4e5a-4b6c-8d7e-0f1a2b3c4d5e.txt";
  await workflow.withholdAttachments([name.toUpperCase().replace("PASTED-TEXT", "pasted-text"), "notes.txt"]);
  await workflow.withholdAttachments([name]);
  assert.deepEqual(await createAutomaticPasteWorkflow(root).withheldAttachments(), [name]);
});
