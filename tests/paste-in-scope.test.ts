import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createAutomaticPasteWorkflow } from "../apps/plugin/dist/paste-workflow.js";
import { temporaryDirectory } from "./cli-helpers.ts";

const fixture = "fixtures/pipeline-pivot/unit-test-noise";
const task = "Fix the failing total unit tests. Keep the public function signature unchanged.";
const uuid = "3f2b8c1a-9d4e-4f6a-8b7c-1e2d3c4b5a69";
const attachedNote = /\[total\.ts lines 1-3: identical to the attached file .+-total\.ts; pasted copy omitted\.\]/;
const workspaceNote = "[total.test.ts lines 1-5: identical to the attached workspace file; pasted copy omitted.]";
const cq01Detected = "\"detectorId\":\"CQ-01\",\"category\":\"noise\",\"outcome\":\"detected\"";

async function scenario(context: Parameters<typeof temporaryDirectory>[0]) {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot home");
  const attachments = join(copilotHome, "attachments");
  const workspace = join(directory, "project workspace");
  await mkdir(attachments, { recursive: true });
  await mkdir(workspace, { recursive: true });
  const [tap, source, testSource] = await Promise.all([
    readFile(`${fixture}/test-output.tap`, "utf8"),
    readFile(`${fixture}/total.ts`, "utf8"),
    readFile(`${fixture}/total.test.ts`, "utf8"),
  ]);
  const attachedSource = join(attachments, `${uuid}-total.ts`);
  await writeFile(attachedSource, source, "utf8");
  await writeFile(join(workspace, "total.test.ts"), testSource, "utf8");
  const workflow = createAutomaticPasteWorkflow(join(directory, "state"), { sourceRoot: workspace, copilotHome });
  return { directory, copilotHome, attachments, workspace, tap, source, testSource, attachedSource, workflow };
}

test("CQ-01 replaces pasted copies of + attached files with file and line references", async (context) => {
  const { tap, source, testSource, attachedSource, workflow } = await scenario(context);
  const prompt = [
    `${task} Attached file: total.ts (${attachedSource}) <copilot-ref kind="file" target-id="total.test.ts" label="total.test.ts" />`,
    "",
    tap,
    "",
    "total.ts",
    source,
    "```ts",
    `${testSource}\`\`\``,
  ].join("\n");

  const result = await workflow.handlePrompt(prompt, undefined, { rawPrompt: prompt });
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected an automatic review.");
  const { summary } = result;
  assert.deepEqual(summary.signals.find(({ id }) => id === "CQ-01"), {
    id: "CQ-01",
    label: "Source-aware paste/source match",
    status: "present",
    finding: "2 pasted blocks exactly match supplied source files.",
  });
  assert.ok(JSON.stringify(summary.pipeline).includes(cq01Detected));
  assert.match(summary.suggestedPrompt, attachedNote);
  assert.ok(summary.suggestedPrompt.includes(workspaceNote));
  assert.doesNotMatch(summary.suggestedPrompt, /return prices\.reduce|assert\.equal\(total\(\[4\]\), 4\)/);
  assert.match(summary.suggestedPrompt, /not ok 121 - total adds positive prices/);
  assert.ok(summary.preparedTokens < summary.originalTokens);
  assert.equal(summary.sourceCount, 3);
  const pending = await workflow.current();
  assert.ok(pending?.schemaVersion === 2);
  assert.deepEqual(pending.inScopeFiles?.map(({ kind, displayName }) => ({ kind, displayName })), [
    { kind: "attachment", displayName: "total.ts" },
    { kind: "workspace", displayName: "total.test.ts" },
  ]);

  // The displayed notes still stand for their files after the user rescores the prompt.
  const rescored = await workflow.rescoreEditedPrompt(summary.suggestedPrompt);
  assert.equal(rescored.sourceCount, 3);
  assert.equal(rescored.summary.signals.find(({ id }) => id === "CQ-01")?.status, "present");
  assert.match(rescored.summary.suggestedPrompt, attachedNote);
  assert.ok(rescored.summary.suggestedPrompt.includes(workspaceNote));

  // "@ Add file" inserts `[File: name]` and the content; an in-scope copy becomes its reference.
  const added = await workflow.rescoreEditedPrompt(`${rescored.summary.suggestedPrompt}\n\n[File: total.ts]\n${source}\n`);
  assert.doesNotMatch(added.summary.suggestedPrompt, /return prices\.reduce/);
  assert.equal(added.summary.suggestedPrompt.match(new RegExp(attachedNote.source, "g"))?.length, 1);
});

test("unattached files, diagnostic attachments and edited copies stay in the pasted prompt", async (context) => {
  const { attachments, tap, source, testSource, attachedSource, workflow } = await scenario(context);
  const attachedLog = join(attachments, `${uuid}-ci.log`);
  await writeFile(attachedLog, tap, "utf8");
  const edited = source.replace("sum + price", "sum - price");
  const prompt = [
    `${task} Attached file: total.ts (${attachedSource}) Attached file: ci.log (${attachedLog})`,
    "",
    tap,
    "",
    "total.ts",
    edited,
    "total.test.ts",
    testSource,
  ].join("\n");

  const result = await workflow.handlePrompt(prompt, undefined, { rawPrompt: prompt });
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected an automatic review.");
  const { summary } = result;
  assert.equal(summary.signals.find(({ id }) => id === "CQ-01")?.status, "absent");
  assert.doesNotMatch(summary.suggestedPrompt, /pasted copy omitted/);
  assert.match(summary.suggestedPrompt, /sum - price/);
  assert.match(summary.suggestedPrompt, /assert\.equal\(total\(\[4\]\), 4\)/);
  assert.equal(summary.sourceCount, 1);
  const pending = await workflow.current();
  assert.deepEqual(pending?.schemaVersion === 2 ? pending.inScopeFiles?.map(({ displayName }) => displayName) : null, ["total.ts"]);
});

test("added evidence and follow-up pastes reuse the recorded in-scope files", async (context) => {
  const { tap, source, testSource, attachedSource, workflow } = await scenario(context);
  const prompt = [
    `${task} Attached file: total.ts (${attachedSource})`,
    "<copilot-ref kind=\"file\" target-id=\"total.test.ts\" label=\"total.test.ts\" />",
    "",
    tap,
    "",
    "total.ts",
    source,
  ].join("\n");
  const initial = await workflow.handlePrompt(prompt, undefined, { rawPrompt: prompt });
  assert.equal(initial.kind, "review");
  if (initial.kind !== "review") throw new Error("Expected an automatic review.");
  assert.match(initial.summary.suggestedPrompt, attachedNote);
  assert.ok(!initial.summary.suggestedPrompt.includes(workspaceNote));

  const withTest = await workflow.addEvidence(testSource, "total.test.ts");
  assert.equal(withTest.sourceCount, 3);
  assert.ok(withTest.summary.suggestedPrompt.includes(workspaceNote));
  assert.doesNotMatch(withTest.summary.suggestedPrompt, /assert\.equal\(total\(\[4\]\), 4\)/);

  const unchanged = await workflow.addEvidence(source, "total.ts");
  assert.deepEqual(unchanged.binding, withTest.binding);

  const followUp = [tap, "", "total.ts", source].join("\n");
  const second = await workflow.handlePrompt(followUp);
  assert.equal(second.kind, "review");
  if (second.kind !== "review") throw new Error("Expected the follow-up paste to update the review.");
  assert.equal(second.summary.sourceCount, 4);
  assert.equal(second.summary.suggestedPrompt.match(new RegExp(attachedNote.source, "g"))?.length, 1);
  assert.doesNotMatch(second.summary.suggestedPrompt, /return prices\.reduce/);
});
