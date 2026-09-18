import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createAutomaticPasteWorkflow } from "../apps/plugin/dist/paste-workflow.js";
import { temporaryDirectory } from "./cli-helpers.ts";

async function preparedWorkflow(context: TestContext) {
  const directory = await temporaryDirectory(context);
  const root = join(directory, "automatic-paste");
  const source = await readFile("fixtures/pipeline-pivot/ci-noise-gap/ci.log", "utf8");
  const workflow = createAutomaticPasteWorkflow(root);
  const result = await workflow.handlePrompt(`Diagnose why this CI job failed\n\n${source}`);
  assert.equal(result.kind, "review");
  return { root, workflow };
}

async function pendingRequest(workflow: ReturnType<typeof createAutomaticPasteWorkflow>) {
  const state = await workflow.current();
  if (state === null || state.schemaVersion !== 2 || state.pipeline === null) {
    throw new Error("Expected a pipeline-bound automatic paste state.");
  }
  return {
    state,
    request: {
      binding: state.binding,
      projectionDigest: state.pipeline.projectionDigest,
    },
  };
}

test("stale automatic paste approval sends nothing after evidence update", async (context) => {
  const { workflow } = await preparedWorkflow(context);
  const before = await pendingRequest(workflow);
  const evidence = await readFile("fixtures/intake/stack-trace.txt", "utf8");
  const after = await workflow.addEvidence(evidence);
  let sends = 0;

  await assert.rejects(
    () => workflow.continueWithPreparedContext(before.request, async () => { sends += 1; }),
    /changed|stale|projection/i,
  );
  assert.equal(sends, 0);
  assert.equal((await workflow.current())?.stage, "awaiting-decision");
  assert.notDeepEqual(after.binding, before.state.binding);
});

test("current automatic paste approval sends the recorded projection exactly once", async (context) => {
  const { workflow } = await preparedWorkflow(context);
  const pending = await pendingRequest(workflow);
  const prompts: string[] = [];

  const continued = await workflow.continueWithPreparedContext(
    pending.request,
    async (prompt) => { prompts.push(prompt); },
  );
  assert.deepEqual(prompts, [pending.state.summary.suggestedPrompt]);
  assert.equal(continued.prompt, pending.state.summary.suggestedPrompt);
  assert.equal(continued.state.stage, "active");
});

test("concurrent automatic paste Go ahead clicks dispatch only one prompt", async (context) => {
  const { workflow } = await preparedWorkflow(context);
  const pending = await pendingRequest(workflow);
  let sends = 0;
  const outcomes = await Promise.allSettled([
    workflow.continueWithPreparedContext(pending.request, async () => {
      sends += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }),
    workflow.continueWithPreparedContext(pending.request, async () => {
      sends += 1;
    }),
  ]);

  assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter((outcome) => outcome.status === "rejected").length, 1);
  assert.equal(sends, 1);
});

test("cancelled automatic paste approvals cannot dispatch", async (context) => {
  const { workflow } = await preparedWorkflow(context);
  const pending = await pendingRequest(workflow);
  await workflow.cancel();
  let sends = 0;

  await assert.rejects(
    () => workflow.continueWithPreparedContext(pending.request, async () => { sends += 1; }),
    /awaiting a Go ahead decision/i,
  );
  assert.equal(sends, 0);
  assert.equal((await workflow.current())?.stage, "cancelled");
});

test("automatic paste binding and projection survive a workflow restart", async (context) => {
  const { root, workflow } = await preparedWorkflow(context);
  const pending = await pendingRequest(workflow);
  const restarted = createAutomaticPasteWorkflow(root);
  const afterRestart = await pendingRequest(restarted);
  const prompts: string[] = [];

  await restarted.continueWithPreparedContext(afterRestart.request, async (prompt) => {
    prompts.push(prompt);
  });
  assert.deepEqual(afterRestart.request, pending.request);
  assert.deepEqual(prompts, [afterRestart.state.summary.suggestedPrompt]);
});

test("uncertain automatic paste send failure does not auto-rearm or resend", async (context) => {
  const { workflow } = await preparedWorkflow(context);
  const pending = await pendingRequest(workflow);
  let sends = 0;

  await assert.rejects(
    () => workflow.continueWithPreparedContext(pending.request, async () => {
      sends += 1;
      throw new Error("uncertain transport failure");
    }),
    /uncertain transport failure/,
  );
  assert.equal(sends, 1);
  assert.equal((await workflow.current())?.stage, "active");

  await workflow.retryAfterSendFailure();
  assert.equal((await workflow.current())?.stage, "active");
  await assert.rejects(
    () => workflow.continueWithPreparedContext(pending.request, async () => { sends += 1; }),
    /awaiting a Go ahead decision|no longer active/i,
  );
  assert.equal(sends, 1);

  await workflow.retryAfterSendFailure({ outcome: "not-sent" });
  const explicitlyRearmed = await pendingRequest(workflow);
  await workflow.continueWithPreparedContext(explicitlyRearmed.request, async () => { sends += 1; });
  assert.equal(sends, 2);
});
