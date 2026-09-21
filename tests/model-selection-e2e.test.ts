import assert from "node:assert/strict";
import { cp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { hashText } from "@context-overflow/core";
import type { Immutable, ModelSelectionRequest } from "@context-overflow/model-selection";
import type { AutomaticPasteState, AutomaticPasteWorkflow } from "../apps/plugin/dist/paste-workflow.js";
import { temporaryDirectory } from "./cli-helpers.ts";

interface CanvasModule {
  startAutomaticPasteCanvas(options: {
    workflow: AutomaticPasteWorkflow;
    onContinue(prompt: string): Promise<void>;
  }): Promise<{ url: string; close(): Promise<void> }>;
}

for (const mode of ["enabled-fake", "failed-fake", "disabled"] as const) {
  test(`packaged post-CQ stage: ${mode} preserves exact canvas handoff`, async (context) => {
    const directory = await temporaryDirectory(context);
    const bundle = join(directory, "external plugin");
    await cp(new URL("../dist/context-overflow", import.meta.url), bundle, { recursive: true });
    const runtime = await import(pathToFileURL(join(bundle, "runtime", "extension-runtime.mjs")).href) as
      typeof import("../apps/plugin/dist/extension-runtime.js");
    const canvas = await import(pathToFileURL(join(bundle, "com.github.copilot", "extensions", "context-overflow", "paste-canvas.mjs")).href) as CanvasModule;
    const captured: Array<Immutable<ModelSelectionRequest>> = [];
    const selector = { async select(input: Immutable<ModelSelectionRequest>) {
      captured.push(input);
      if (mode === "failed-fake") throw new Error("UNSAFE_PRIVATE_ERROR");
      return { action: "keep-current", currentModelId: null, recommendedModelId: null,
        eligibleModelIds: [], reasons: ["Explicit synthetic fixture; no live host metadata."] };
    } };
    const workflow = runtime.createAutomaticPasteWorkflow(join(directory, "session"),
      mode === "disabled" ? {} : { modelSelection: { selector } });
    const original = `Diagnose this failure\n\n${await readFile("fixtures/ask/full-test-run.tap", "utf8")}`;
    await workflow.handlePrompt(original);
    const sends: string[] = [];
    const opened = await canvas.startAutomaticPasteCanvas({ workflow, async onContinue(prompt) { sends.push(prompt); } });
    context.after(() => opened.close());
    const url = new URL(opened.url);
    const headers = { "content-type": "application/json", origin: url.origin,
      "x-context-overflow-token": url.hash.slice(1) };
    assert.equal((await fetch(url.origin)).status, 200);
    assert.equal((await fetch(`${url.origin}/api/state`)).status, 403);
    const response = await fetch(`${url.origin}/api/state`, { headers });
    assert.equal(response.status, 200);
    const state = await response.json() as AutomaticPasteState;
    assert.ok(state.schemaVersion === 2 && state.pipeline);
    assert.equal(state.summary.signals.length, 7);
    assert.equal((await workflow.writeGate())?.decision, "deny");
    assert.equal(captured.length, mode === "disabled" ? 0 : 1);
    if (mode === "disabled") {
      assert.equal("modelSelection" in state.summary, false);
    } else {
      assert.equal(captured[0]?.prompt, state.summary.suggestedPrompt);
      assert.notEqual(captured[0]?.prompt, original);
      assert.deepEqual(captured[0]?.completedSignals.signals, state.summary.signals);
      assert.equal(state.summary.modelSelection?.binding.promptDigest, hashText(state.summary.suggestedPrompt));
      assert.equal(state.summary.modelSelection?.status, mode === "failed-fake" ? "unavailable" : "ready");
      assert.equal(state.summary.modelSelection?.automaticRouting, false);
      assert.doesNotMatch(JSON.stringify(state), /UNSAFE_PRIVATE_ERROR/);
    }
    const bound = { binding: state.binding, projectionDigest: state.pipeline.projectionDigest };
    const stale = await fetch(`${url.origin}/api/continue`, { method: "POST", headers,
      body: JSON.stringify({ ...bound, projectionDigest: hashText("wrong") }) });
    assert.equal(stale.status, 422);
    assert.deepEqual(sends, []);
    const continued = await fetch(`${url.origin}/api/continue`, { method: "POST", headers, body: JSON.stringify(bound) });
    assert.equal(continued.status, 200);
    assert.equal((await continued.json() as AutomaticPasteState).stage, "active");
    assert.deepEqual(sends.map((prompt) => Buffer.from(prompt)), [Buffer.from(state.summary.suggestedPrompt)]);
    const duplicate = await fetch(`${url.origin}/api/continue`, { method: "POST", headers, body: JSON.stringify(bound) });
    assert.equal(duplicate.status, 422);
    assert.equal(sends.length, 1);
  });
}