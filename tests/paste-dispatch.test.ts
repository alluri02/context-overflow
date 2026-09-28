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

test("files picked from the workspace attach sources unchanged and logs as a reduced copy", async (context) => {
  const { root, workspace, tap, workflow } = await workspaceScenario(context);

  const matches = await workflow.listWorkspaceFiles("total");
  assert.deepEqual(matches.files.map(({ path }) => path).sort(), ["src/total.test.ts", "src/total.ts"]);
  assert.ok(matches.files.every(({ attachable }) => attachable));
  const everything = await workflow.listWorkspaceFiles();
  assert.ok(everything.files.some(({ path, attachable }) => path === "logs/ci.log" && !attachable));
  assert.ok(!everything.files.some(({ path }) => path.startsWith("node_modules/")));

  const chips = await workflow.describeAttachments(["src/total.ts", "logs/ci.log"]);
  assert.deepEqual(chips.map(({ locator, path, mode }) => ({ locator, path, mode })), [
    { locator: "src/total.ts", path: "src/total.ts", mode: "attach" },
    { locator: "logs/ci.log", path: "logs/ci.log", mode: "reduce" },
  ]);
  await assert.rejects(workflow.describeAttachments(["../outside.ts"]), /inside this session's workspace/);

  const pending = await workflow.current();
  assert.ok(pending !== null);
  const rescored = await workflow.rescoreEditedPrompt(pending.summary.suggestedPrompt, ["src/total.ts", "logs/ci.log"]);
  assert.equal(rescored.sourceCount, 3);
  // Attached files travel as attachments, so neither is repeated in the prompt text.
  assert.doesNotMatch(rescored.summary.suggestedPrompt, /return prices\.reduce|pasted copy omitted|logs\/ci\.log/);
  assert.match(rescored.summary.suggestedPrompt, /not ok 121 - total adds positive prices/);
  assert.deepEqual(
    rescored.schemaVersion === 2 ? rescored.canvasAttachments?.map(({ path, mode }) => ({ path, mode })) : null,
    [{ path: "src/total.ts", mode: "attach" }, { path: "logs/ci.log", mode: "reduce" }],
  );

  const sends: Array<{ prompt: string; attachments: readonly AutomaticPasteAttachment[] }> = [];
  await assert.rejects(
    workflow.continueWithPreparedContext(continueRequest(rescored, { attachments: ["src/total.ts"] }), async (prompt, attachments) => {
      sends.push({ prompt, attachments });
    }),
    /changed since the last rescore/,
  );
  assert.equal(sends.length, 0);
  assert.equal((await workflow.current())?.stage, "awaiting-decision");

  await workflow.continueWithPreparedContext(
    continueRequest(rescored, { attachments: ["logs/ci.log", "src\\total.ts"] }),
    async (prompt, attachments) => { sends.push({ prompt, attachments }); },
  );
  assert.equal(sends.length, 1);
  assert.equal(sends[0]?.prompt, rescored.summary.suggestedPrompt);
  const [source, log] = sends[0]?.attachments ?? [];
  assert.deepEqual(source, { type: "file", path: await realpath(join(workspace, "src", "total.ts")), displayName: "src/total.ts" });
  assert.equal(log?.displayName, "logs/ci.log (reduced)");
  assert.ok(log?.path.startsWith(root));
  const reduced = await readFile(log?.path ?? "", "utf8");
  assert.match(reduced, /not ok 121 - total adds positive prices/);
  assert.ok(reduced.length < tap.length);
});

test("an uploaded source file is attached like + and satisfies the file the failure names", async (context) => {
  const directory = await temporaryDirectory(context);
  const prompt = await readFile("fixtures/demo-1/prompt.txt", "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  assert.equal((await workflow.handlePrompt(prompt)).kind, "review");
  const pending = await workflow.current();
  assert.ok(pending !== null);
  assert.ok(pending.summary.namedButAbsent.includes("src/reservations/clock.ts"));

  const clock = "export function reservationClock(now: number): number {\n  return now - 1200;\n}\n";
  const chip = await workflow.storeUpload("C:\\snapshots\\clock.ts", clock);
  assert.equal(chip.path, "clock.ts");
  assert.equal(chip.mode, "attach");
  assert.match(chip.locator, /^upload:[0-9a-f-]{36}-clock\.ts$/);

  const rescored = await workflow.rescoreEditedPrompt(pending.summary.suggestedPrompt, [chip.locator]);
  assert.ok(!rescored.summary.namedButAbsent.includes("src/reservations/clock.ts"));
  assert.ok(rescored.summary.namedButAbsent.includes("src/orders/calculate-total.ts"));
  assert.doesNotMatch(rescored.summary.suggestedPrompt, /reservationClock/);
  const sent: string[] = [];
  await workflow.continueWithPreparedContext(
    continueRequest(rescored, { attachments: [chip.locator] }),
    async (_prompt, attachments) => { sent.push(...attachments.map(({ displayName }) => displayName)); },
  );
  assert.deepEqual(sent, ["clock.ts"]);
  await assert.rejects(workflow.storeUpload("big.log", "x".repeat(1024 * 1024 + 1)), /stage|awaiting|1 MiB/);
});

test("a pasted source copy of a file attached in the panel is referenced exactly like +", async (context) => {
  const { workspace, tap, workflow } = await workspaceScenario(context);
  const implementation = await readFile(join(workspace, "src", "total.ts"), "utf8");
  const pending = await workflow.current();
  assert.ok(pending !== null);
  // The user pastes the file's content into the edited prompt and also attaches the file.
  const edited = `${pending.summary.suggestedPrompt}\n\nsrc/total.ts\n${implementation}`;
  const rescored = await workflow.rescoreEditedPrompt(edited, ["src/total.ts"]);
  assert.doesNotMatch(rescored.summary.suggestedPrompt, /return prices\.reduce/);
  assert.ok(rescored.summary.suggestedPrompt.includes(
    "[src/total.ts lines 1-3: identical to the attached workspace file; pasted copy omitted.]",
  ));
  assert.equal(rescored.summary.signals.find(({ id }) => id === "CQ-01")?.finding,
    "1 pasted block exactly matches a supplied source file.");
  // Rescoring the shown prompt keeps the reference while the file stays attached.
  const again = await workflow.rescoreEditedPrompt(rescored.summary.suggestedPrompt, ["src/total.ts"]);
  assert.ok(again.summary.suggestedPrompt.includes("identical to the attached workspace file"));
  // Attached without a pasted copy, the file is only an attachment.
  const plain = await workflow.rescoreEditedPrompt(`${task}\n\n${tap}`, ["src/total.ts"]);
  assert.doesNotMatch(plain.summary.suggestedPrompt, /pasted copy omitted/);
});

test("attached source code adds no failures to the evidence score", async (context) => {
  const { workspace, workflow } = await workspaceScenario(context);
  await writeFile(join(workspace, "src", "guard.ts"), [
    "export function guard(value: number): number {",
    "  if (value < 0) throw new Error(\"ERR_NEGATIVE: value must not be negative\");",
    "  if (Number.isNaN(value)) throw new TypeError(\"ERR_NAN: value is not a number\");",
    "  return value;",
    "}",
    "",
  ].join("\n"), "utf8");
  const pending = await workflow.current();
  assert.ok(pending !== null);
  const without = await workflow.rescoreEditedPrompt(pending.summary.suggestedPrompt);
  const withCode = await workflow.rescoreEditedPrompt(pending.summary.suggestedPrompt, ["src/guard.ts"]);
  assert.ok(withCode.summary.percent >= without.summary.percent,
    `attaching code lowered coverage from ${without.summary.percent} to ${withCode.summary.percent}`);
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
  const none = await workflow.rescoreEditedPrompt(both.summary.suggestedPrompt);
  assert.equal(none.schemaVersion === 2 ? none.canvasAttachments : "legacy", undefined);
  assert.equal(none.sourceCount, 1);
  const one = await workflow.rescoreEditedPrompt(none.summary.suggestedPrompt, ["src/total.ts"]);
  assert.equal(one.sourceCount, 2);
  assert.deepEqual(one.schemaVersion === 2 ? one.canvasAttachments?.map(({ path, locator, mode }) => ({ path, locator, mode })) : null, [
    { path: "src/total.ts", locator: "src/total.ts", mode: "attach" },
  ]);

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

test("supplying the project files a failing stack names raises bug-fix causal coverage", async (context) => {
  const directory = await temporaryDirectory(context);
  const workspace = join(directory, "workspace");
  await mkdir(join(workspace, "lib"), { recursive: true });
  await mkdir(join(workspace, "spec"), { recursive: true });
  const source = [
    "export function shippingCost(weightKg: number): number {",
    "  const base = 5;",
    "  return base + weightKg * 2;",
    "}",
    "",
  ].join("\n");
  const spec = [
    "import { expect, test } from \"vitest\";",
    "import { shippingCost } from \"../lib/shipping\";",
    "test(\"heavy parcels use the bulk rate\", () => {",
    "  expect(shippingCost(20)).toBe(30);",
    "});",
    "",
  ].join("\n");
  await writeFile(join(workspace, "lib", "shipping.ts"), source, "utf8");
  await writeFile(join(workspace, "spec", "shipping.test.ts"), spec, "utf8");
  const log = [
    "Fix the bulk shipping rate so heavy parcels are charged correctly without changing the shippingCost signature.",
    "",
    ...Array.from({ length: 40 }, (_, index) => `ok ${index + 1} - shipping > light parcel case ${index + 1}`),
    " FAIL  spec/shipping.test.ts > heavy parcels use the bulk rate",
    "AssertionError: expected 45 to be 30 // Object.is equality",
    "Expected: 30",
    "Received: 45",
    "    at shippingCost (lib/shipping.ts:3:15)",
    "    at spec/shipping.test.ts:4:10",
    " Test Files  1 failed (1)",
  ].join("\n");
  const workflow = createAutomaticPasteWorkflow(join(directory, "state"), { sourceRoot: workspace });
  assert.equal((await workflow.handlePrompt(log)).kind, "review");
  const pending = await workflow.current();
  assert.ok(pending !== null);
  const one = await workflow.rescoreEditedPrompt(pending.summary.suggestedPrompt, ["lib/shipping.ts"]);
  const both = await workflow.rescoreEditedPrompt(pending.summary.suggestedPrompt, ["lib/shipping.ts", "spec/shipping.test.ts"]);
  assert.ok(one.summary.percent > pending.summary.percent || one.summary.percent === pending.summary.percent,
    `one file lowered coverage from ${pending.summary.percent} to ${one.summary.percent}`);
  assert.ok(both.summary.percent > one.summary.percent,
    `supplying every named file did not raise coverage (${one.summary.percent} -> ${both.summary.percent})`);
  assert.equal(both.summary.namedButAbsent.length, 0);
});