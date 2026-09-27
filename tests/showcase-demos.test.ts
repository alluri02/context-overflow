import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createAutomaticPasteWorkflow } from "../apps/plugin/dist/paste-workflow.js";
import { root, temporaryDirectory } from "./cli-helpers.ts";

const demos = join(root, "demo");

function fixture(...parts: string[]): Promise<string> {
  return readFile(join(demos, ...parts), "utf8");
}

function withTerminal(prompt: string, content: string): string {
  return `${prompt}\n\n[Terminal output]\n${content}\n`;
}

test("React demo raises coverage at each existing evidence step in a plain chat", async (context) => {
  const directory = await temporaryDirectory(context);
  const scenario = "1 - react product list";
  // The extension always passes the chat's working folder; a plain chat's folder is empty.
  const chatFolder = join(directory, "chat");
  await mkdir(chatFolder);
  const workflow = createAutomaticPasteWorkflow(join(directory, "react"), { sourceRoot: chatFolder });
  const first = await workflow.handlePrompt(await fixture(scenario, "prompt.txt"));
  assert.equal(first.kind, "review");
  if (first.kind !== "review") throw new Error("The React paste must open a review.");
  assert.equal(first.summary.workflow?.label, "bug_fix");

  const trace = await workflow.rescoreEditedPrompt(withTerminal(
    first.summary.suggestedPrompt,
    await fixture(scenario, "evidence", "console-stack.txt"),
  ));
  const attachments = [];
  for (const path of ["src/components/ProductList.jsx", "src/App.jsx"]) {
    attachments.push(await workflow.storeUpload(
      path,
      await fixture(scenario, "evidence", ...path.split("/")),
    ));
  }
  assert.ok(attachments.every(({ mode }) => mode === "attach"));
  const files = await workflow.rescoreEditedPrompt(
    trace.summary.suggestedPrompt,
    attachments.map(({ locator }) => locator),
  );

  assert.deepEqual(
    [first.summary.percent, trace.summary.percent, files.summary.percent],
    [28.5, 42, 100],
  );
  assert.equal(trace.summary.pipeline?.evidenceCoverage.parameters
    .find(({ id }) => id === "primary_failure_point_resolution")?.status, "absent");
  assert.equal(files.summary.pipeline?.evidenceCoverage.parameters
    .find(({ id }) => id === "primary_failure_point_resolution")?.status, "satisfied");
  assert.equal(files.summary.verdict, "sufficient");
  assert.deepEqual(files.summary.namedButAbsent, []);
  assert.equal(files.summary.preparedTokens < first.summary.originalTokens * 0.65, true);
});

test("CI demo recovers the hidden cause when the full log is attached", async (context) => {
  const directory = await temporaryDirectory(context);
  const scenario = "2 - ci incident";
  const workflow = createAutomaticPasteWorkflow(join(directory, "ci"), {
    sourceRoot: join(demos, scenario, "workspace"),
  });
  const first = await workflow.handlePrompt(await fixture(scenario, "prompt.txt"));
  assert.equal(first.kind, "review");
  if (first.kind !== "review") throw new Error("The CI paste must open a review.");
  assert.equal(first.summary.workflow?.label, "ci_failure");
  assert.deepEqual(first.summary.namedButAbsent, [
    "services/worker/integration/lease-renewal.test.ts",
    "services/worker/src/queue/lease.ts",
    "services/worker/src/queue/scheduler.ts",
  ]);

  const terminal = withTerminal(
    first.summary.suggestedPrompt,
    await fixture(scenario, "captures", "redis-slowlog.txt"),
  );
  const log = "logs/ci-run-4812-full.log";
  const [chip] = await workflow.describeAttachments([log]);
  assert.equal(chip?.mode, "reduce");
  assert.equal(chip?.lines, 418);
  const full = await workflow.rescoreEditedPrompt(terminal, [log]);
  assert.ok(full.summary.namedButAbsent.includes("services/worker/src/store/lease-store.ts"));
  const sourcePaths = [
    "services/worker/src/queue/lease.ts",
    "services/worker/src/queue/scheduler.ts",
    "services/worker/src/store/lease-store.ts",
    "services/worker/integration/lease-renewal.test.ts",
  ];
  const withSources = await workflow.rescoreEditedPrompt(
    full.summary.suggestedPrompt,
    [log, ...sourcePaths],
  );

  assert.deepEqual(
    [first.summary.percent, full.summary.percent, withSources.summary.percent],
    [65, 80, 80],
  );
  const status = (state: typeof first | typeof full, id: string) =>
    state.summary.pipeline?.evidenceCoverage.parameters.find((parameter) => parameter.id === id)?.status;
  assert.equal(status(first, "causal_chain"), "absent");
  assert.equal(status(full, "causal_chain"), "partial");
  assert.deepEqual(withSources.summary.namedButAbsent, []);
  assert.ok(first.summary.savedPercent >= 60);
  assert.ok(full.summary.savedPercent >= 50);
  assert.equal(full.summary.verdict, "partial");

  const pending = await workflow.current();
  assert.ok(pending?.schemaVersion === 2 && pending.pipeline !== null);
  await workflow.continueWithPreparedContext({
    binding: pending.binding,
    projectionDigest: pending.pipeline.projectionDigest,
    attachments: [log, ...sourcePaths],
  }, async (_prompt, delivered) => {
    const copy = delivered.find(({ displayName }) => displayName === `${log} (reduced)`);
    assert.ok(copy);
    const content = await readFile(copy.path, "utf8");
    assert.ok(content.split(/\r?\n/).length < 100);
    assert.match(content, /Caused by: TimeoutError/);
    assert.match(content, /slowlog: EVALSHA took 5230ms/);
  });
});

test("pricing demo crosses the sufficiency threshold when the named test is attached", async (context) => {
  const directory = await temporaryDirectory(context);
  const scenario = "3 - pricing bug fix";
  const prompt = await fixture(scenario, "prompt.txt");
  const workflow = createAutomaticPasteWorkflow(join(directory, "pricing"), {
    sourceRoot: join(demos, scenario, "workspace"),
  });
  const ref = '<copilot-ref kind="file" target-id="src/pricing/discount.ts" label="src/pricing/discount.ts" />';
  const first = await workflow.handlePrompt(prompt, undefined, { rawPrompt: `${prompt}\n${ref}` });
  assert.equal(first.kind, "review");
  if (first.kind !== "review") throw new Error("The pricing paste must open a review.");
  assert.equal(first.summary.workflow?.label, "bug_fix");
  assert.deepEqual(first.summary.namedButAbsent, ["tests/pricing/discount.test.ts"]);

  const testFile = "tests/pricing/discount.test.ts";
  const withTest = await workflow.rescoreEditedPrompt(first.summary.suggestedPrompt, [testFile]);
  assert.deepEqual([first.summary.percent, withTest.summary.percent], [90, 100]);
  assert.equal(withTest.summary.verdict, "sufficient");
  assert.deepEqual(withTest.summary.namedButAbsent, []);
  assert.ok(withTest.summary.savedPercent >= 60);
});
