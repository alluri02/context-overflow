import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hashText } from "@context-overflow/core";
import type { Immutable, ModelSelectionRequest, ModelSelectorPort } from "@context-overflow/model-selection";
import { createAutomaticPasteWorkflow } from "../apps/plugin/dist/paste-workflow.js";
import { temporaryDirectory } from "./cli-helpers.ts";

function capture(calls: Array<Immutable<ModelSelectionRequest>>): ModelSelectorPort {
  return { async select(request) {
    calls.push(request);
    return { action: "keep-current", currentModelId: null, recommendedModelId: null,
      eligibleModelIds: [], reasons: ["Synthetic selector: customer host discovery is not enabled."] };
  } };
}

async function original(): Promise<string> {
  return `Diagnose this failure\n\n${await readFile("fixtures/ask/full-test-run.tap", "utf8")}`;
}

test("workflow invokes model selection after seven CQ results on the exact reduced projection, never the original", async (context) => {
  const calls: Array<Immutable<ModelSelectionRequest>> = [];
  const workflow = createAutomaticPasteWorkflow(join(await temporaryDirectory(context), "review"), {
    modelSelection: { selector: capture(calls) },
  });
  const input = await original();
  const result = await workflow.handlePrompt(input);
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected review.");
  assert.equal(calls.length, 1);
  const selected = calls[0]!;
  assert.equal(selected.prompt, result.summary.suggestedPrompt);
  assert.notEqual(selected.prompt, input);
  assert.deepEqual(selected.completedSignals.signals, result.summary.signals);
  assert.deepEqual(selected.completedSignals.signals.map(({ id }) => id), ["CQ-01", "CQ-02", "CQ-03", "CQ-04", "CQ-05", "CQ-06", "CQ-07"]);
  assert.equal(selected.inputTokens.count, result.summary.preparedTokens);
  assert.equal(selected.binding.promptDigest, hashText(result.summary.suggestedPrompt));
  assert.equal(result.summary.modelSelection?.binding.promptDigest, selected.binding.promptDigest);
  assert.equal(result.summary.signals.length, 7);
  assert.doesNotMatch(result.summary.suggestedPrompt, /Synthetic selector|post-context-model-selection/);
  assert.equal((await workflow.writeGate())?.decision, "deny");
  const state = await workflow.current();
  assert.ok(state?.schemaVersion === 2 && state.pipeline);
  let sent = "";
  await workflow.continueWithPreparedContext({ binding: state.binding, projectionDigest: state.pipeline.projectionDigest },
    async (prompt) => { sent = prompt; });
  assert.equal(sent, result.summary.suggestedPrompt);
  assert.equal(calls.length, 1, "No second evaluation or provider call at exact-text dispatch in M1.");
});

test("disabled stage preserves existing summary shape and ordinary prompts do not invoke it", async (context) => {
  const directory = await temporaryDirectory(context);
  const calls: Array<Immutable<ModelSelectionRequest>> = [];
  const withStage = createAutomaticPasteWorkflow(join(directory, "ordinary"), { modelSelection: { selector: capture(calls) } });
  assert.deepEqual(await withStage.handlePrompt("Explain a short question."), { kind: "pass" });
  assert.equal(calls.length, 0);
  const disabled = createAutomaticPasteWorkflow(join(directory, "disabled"));
  const result = await disabled.handlePrompt(await original());
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected review.");
  assert.equal("modelSelection" in result.summary, false);
});

test("rescore and evidence addition select again only after their new seven-signal projection", async (context) => {
  const calls: Array<Immutable<ModelSelectionRequest>> = [];
  const root = join(await temporaryDirectory(context), "review");
  const workflow = createAutomaticPasteWorkflow(root, { modelSelection: { selector: capture(calls) } });
  await workflow.handlePrompt(await original());
  const before = await workflow.current();
  assert.ok(before);
  const edited = `${before.summary.suggestedPrompt}\nERROR: additional detail λ`;
  const rescored = await workflow.rescoreEditedPrompt(edited);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.prompt, rescored.summary.suggestedPrompt);
  assert.equal(calls[1]?.binding.reviewGeneration, rescored.binding.generation);
  assert.notEqual(calls[1]?.binding.reviewGeneration, calls[0]?.binding.reviewGeneration);
  const added = await workflow.addEvidence("ERROR: a newly supplied detail\nexit code: 1");
  assert.equal(calls.length, 3);
  assert.equal(calls[2]?.prompt, added.summary.suggestedPrompt);
  assert.deepEqual(calls[2]?.completedSignals.signals, added.summary.signals);
  assert.deepEqual(await createAutomaticPasteWorkflow(root).current(), added, "New optional records remain readable without enabling selection.");
});

test("selector outages do not bypass gates or prevent existing explicit continuation", async (context) => {
  const workflow = createAutomaticPasteWorkflow(join(await temporaryDirectory(context), "review"), {
    modelSelection: { selector: { async select() { throw new Error("private-provider-detail"); } } },
  });
  const result = await workflow.handlePrompt(await original());
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected review.");
  assert.equal(result.summary.modelSelection?.status, "unavailable");
  assert.doesNotMatch(JSON.stringify(result), /private-provider-detail/);
  assert.equal((await workflow.writeGate())?.decision, "deny");
  const state = await workflow.current();
  assert.ok(state?.schemaVersion === 2 && state.pipeline);
  const continued = await workflow.continueWithPreparedContext({ binding: state.binding, projectionDigest: state.pipeline.projectionDigest });
  assert.equal(continued.prompt, result.summary.suggestedPrompt);
});

test("alternate edited/original sends discard advice for the suggested-only projection", async (context) => {
  const directory = await temporaryDirectory(context);
  const input = await original();
  for (const variant of ["edited", "original"] as const) {
    const workflow = createAutomaticPasteWorkflow(join(directory, variant), { modelSelection: { selector: capture([]) } });
    await workflow.handlePrompt(input);
    const state = await workflow.current();
    assert.ok(state?.schemaVersion === 2 && state.pipeline);
    assert.ok(state.summary.modelSelection);
    const binding = { binding: state.binding, projectionDigest: state.pipeline.projectionDigest };
    const continued = variant === "edited"
      ? await workflow.continueWithPreparedContext({ ...binding, prompt: "A different edited task." })
      : await workflow.continueWithOriginalPrompt(binding);
    assert.equal(continued.prompt, variant === "edited" ? "A different edited task." : input);
    assert.equal("modelSelection" in continued.state.summary, false);
  }
});

test("persisted advice for a different prompt/review is rejected on reload", async (context) => {
  const root = join(await temporaryDirectory(context), "review");
  const workflow = createAutomaticPasteWorkflow(root, { modelSelection: { selector: capture([]) } });
  await workflow.handlePrompt(await original());
  const state = await workflow.current();
  assert.ok(state?.summary.modelSelection);
  state.summary.modelSelection.binding.promptDigest = hashText("different");
  await writeFile(join(root, "state.json"), JSON.stringify(state), "utf8");
  await assert.rejects(createAutomaticPasteWorkflow(root).current(), /model advice is not bound/);
});