import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { z } from "zod";
import { countTokens, DeveloperSignalIdSchema, hashText, utf8EstimateTokenizer } from "@context-overflow/core";
import { ModelReviewViewSchema, ModelSelectionRequestSchema } from "@context-overflow/model-selection";
import { createCustomerModelAdapter } from "../apps/plugin/dist/customer-model.js";
import { createModelReviewController } from "../apps/plugin/dist/model-review.js";
import type { ModelReviewController } from "../apps/plugin/dist/model-review.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

// Synthetic ready context isolates HTTP/canvas decisions. Real seven-CQ gate
// precedence is covered separately by model-selection-workflow and packaged E2E.
async function fixture(context: test.TestContext, delayed = false) {
  const prompt = "Write a commit message for this change.";
  const generation = randomUUID();
  const binding = { generation, revision: 1 };
  const projectionDigest = hashText(prompt);
  const inputSchema = z.strictObject({ binding: z.object({ generation: z.literal(generation), revision: z.literal(1) }),
    projectionDigest: z.literal(projectionDigest), prompt: z.string().optional() });
  let stage = "awaiting-decision";
  const input = { binding, projectionDigest, prompt };
  let currentModelId = "current";
  const switches: string[] = [];
  const sends: string[] = [];
  const entered = deferred();
  const release = deferred();
  const models = [{ id: "current" }, { id: "fast" },
    { modelId: "provider/uncurated", name: "<img src=x onerror=alert(1)>" },
    { id: "disabled", disabled: true }];
  const host = createCustomerModelAdapter({ sessionId: randomUUID(), rpc: { model: {
    async getCurrent() { return { modelId: currentModelId }; },
    async list() { return { list: models }; },
    async switchTo(request) {
      assert.deepEqual(request, { modelId: "fast", requireAvailable: true, runCompactionPreflight: true });
      switches.push(request.modelId);
      entered.resolve();
      if (delayed) await release.promise;
      currentModelId = request.modelId;
      return { modelId: currentModelId };
    },
  } } }, 5_000);
  const controller = createModelReviewController({ host, policy: { version: "synthetic-canvas-v1", entries: [
    { modelId: "current", categories: ["deeper-reasoning"], metadataConfidence: "reliable" },
    { modelId: "fast", categories: ["fast"], metadataConfidence: "reliable" },
  ] }, async context(value) {
    const parsed = inputSchema.parse(value);
    assert.equal(stage, "awaiting-decision");
    const selected = parsed.prompt ?? prompt;
    return ModelSelectionRequestSchema.parse({ schemaVersion: 1, promptOrigin: selected === prompt ? "suggested" : "edited", prompt: selected,
      binding: { promptDigest: hashText(selected), reviewGeneration: generation, reviewRevision: 1 },
      completedSignals: { method: "developer-signals-v1", signals: DeveloperSignalIdSchema.options.map((id) => ({
        id, label: id, status: "not-applicable", finding: "Synthetic completed context check.",
      })) }, gate: { decision: "proceed", readiness: "ready" }, inputTokens: countTokens(selected, utf8EstimateTokenizer) });
  } });
  const canvas = await import(new URL("../apps/plugin/copilot-extension/context-overflow/paste-canvas.mjs", import.meta.url).href) as {
    startAutomaticPasteCanvas(options: { workflow: unknown; modelReview: ModelReviewController; onContinue(prompt: string): Promise<void> }):
      Promise<{ url: string; close(): Promise<void> }>;
  };
  const state = () => ({ stage, binding, pipeline: { projectionDigest }, summary: { suggestedPrompt: prompt } });
  const opened = await canvas.startAutomaticPasteCanvas({ modelReview: controller, workflow: {
    async current() { return state(); },
    async rescoreEditedPrompt() { throw new Error("Synthetic fixture does not rescore."); },
    async continueWithPreparedContext(value: unknown, dispatch: (prompt: string) => Promise<void>) {
      const parsed = inputSchema.parse(value);
      assert.equal(stage, "awaiting-decision");
      stage = "active";
      await dispatch(parsed.prompt ?? prompt);
      return { prompt: parsed.prompt ?? prompt, state: state() };
    },
  }, async onContinue(value) { sends.push(value); } });
  context.after(async () => { release.resolve(); await opened.close(); });
  const url = new URL(opened.url);
  const headers = { "content-type": "application/json", origin: url.origin, "x-context-overflow-token": url.hash.slice(1) };
  const post = (route: string, body: unknown) => fetch(`${url.origin}${route}`, { method: "POST", headers, body: JSON.stringify(body) });
  const refresh = async () => {
    const response = await post("/api/model-review", input);
    assert.equal(response.status, 200);
    return ModelReviewViewSchema.parse(await response.json());
  };
  return { input, post, refresh, switches, sends, entered, release, url, headers };
}

test("canvas HTTP with real controller: all models, reject, accept, and separate exact-text continuation", async (context) => {
  const f = await fixture(context);
  assert.equal((await fetch(`${f.url.origin}/api/model-review`, { method: "POST", body: "{}" })).status, 403);
  const html = await (await fetch(f.url.origin)).text();
  assert.match(html, /Model suggestion/);
  assert.doesNotMatch(html, /Model fit after 7 context checks|id="model-refresh"/);
  assert.match(html, /model-cost-value|AI inference cost reduced by/);
  assert.doesNotMatch(html, /vendor-quoted or billed price|per 1M tokens/);
  assert.match(html, /Accept model suggestion/);
  assert.match(html, /Reject suggestion/);
  let advice = await f.refresh();
  assert.equal(advice.result.recommendedModelId, "fast");
  assert.deepEqual(advice.availableModels.map(({ id }) => id), ["current", "fast", "provider/uncurated", "disabled"]);
  assert.equal(advice.availableModels[3]?.enabled, false);
  assert.deepEqual(advice.result.eligibleModelIds, ["fast"]);
  let response = await f.post("/api/model-decision", { ...f.input, adviceId: advice.adviceId, choice: "reject" });
  assert.equal(response.status, 200);
  assert.equal(ModelReviewViewSchema.parse(await response.json()).decision, "rejected");
  assert.deepEqual(f.switches, []);
  assert.deepEqual(f.sends, []);
  advice = await f.refresh();
  for (const forged of [{ modelId: "provider/uncurated" }, { prompt: `${f.input.prompt} changed` }, { adviceId: randomUUID() }]) {
    response = await f.post("/api/model-decision", { ...f.input, adviceId: advice.adviceId, choice: "accept", ...forged });
    assert.equal(response.status, 422);
    assert.deepEqual(f.switches, []);
  }
  response = await f.post("/api/model-decision", { ...f.input, adviceId: advice.adviceId, choice: "accept" });
  assert.equal(response.status, 200);
  const accepted = ModelReviewViewSchema.parse(await response.json());
  assert.equal(accepted.decision, "accepted");
  assert.equal(accepted.observedCurrentModelId, "fast");
  assert.deepEqual(f.switches, ["fast"]);
  assert.deepEqual(f.sends, []);
  assert.equal((await f.post("/api/model-decision", { ...f.input, adviceId: advice.adviceId, choice: "accept" })).status, 422);
  assert.equal((await f.post("/api/continue", f.input)).status, 200);
  assert.deepEqual(f.sends, [f.input.prompt]);
});

test("canvas serializes pending model acceptance against prompt continuation and rescoring", async (context) => {
  const f = await fixture(context, true);
  const advice = await f.refresh();
  const accepted = f.post("/api/model-decision", { ...f.input, adviceId: advice.adviceId, choice: "accept" });
  await f.entered.promise;
  for (const route of ["/api/continue", "/api/rescore", "/api/model-review", "/api/model-decision"]) {
    assert.equal((await f.post(route, f.input)).status, 409);
  }
  assert.deepEqual(f.sends, []);
  f.release.resolve();
  assert.equal((await accepted).status, 200);
  assert.equal((await f.post("/api/continue", f.input)).status, 200);
  assert.deepEqual(f.sends, [f.input.prompt]);
});