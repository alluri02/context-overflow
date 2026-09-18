import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { request } from "node:http";
import type { OutgoingHttpHeaders } from "node:http";
import test from "node:test";
import type { TestContext } from "node:test";
import { startPreview } from "@context-overflow/preview";
import type { PreviewOptions } from "@context-overflow/preview";
import { prepareContext } from "@context-overflow/reducer";
import { inspectReceipt, ReviewError } from "@context-overflow/review";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryReviewStore } from "./review-helpers.ts";

test("configured browser bundle does not initialize the Node-only review journal", async () => {
  const directory = new URL("../apps/preview/dist/client/assets/", import.meta.url);
  const files = (await readdir(directory)).filter((name) => name.endsWith(".js"));
  assert.ok(files.length > 0);
  let bundle = "";
  for (const file of files) {
    const source = await readFile(new URL(file, directory), "utf8");
    bundle += source;
    assert.doesNotMatch(source, /context-overflow:active-local-review:v1/,
      "UI schema imports must not eagerly hash the Node-only review journal key");
  }
  assert.match(bundle, /Model suggestion/);
  assert.doesNotMatch(bundle, /Model fit after 7 context checks|Refresh model review/);
  assert.match(bundle, /AI inference cost reduced by/);
  assert.doesNotMatch(bundle, /vendor-quoted or billed price|per 1M tokens/);
});

function http(url: string, path: string, method = "GET", body?: unknown, headers: OutgoingHttpHeaders = {}) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const outgoing = request({
      hostname: "127.0.0.1", port: new URL(url).port, path, method,
      headers: Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined)),
    }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.once("error", reject);
      incoming.once("end", () => resolve({ status: incoming.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
    });
    outgoing.once("error", reject);
    outgoing.setTimeout(15_000, () => outgoing.destroy(new Error("Synthetic preview request timed out.")));
    outgoing.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function setup(context: TestContext, modelReview?: PreviewOptions["modelReview"]) {
  const store = new MemoryReviewStore();
  const prepared = await prepareContext(intakeOf([{ id: "source", content: "ERROR synthetic failure\n" }], "diagnose"), store);
  const preview = await startPreview({
    store, caseHandle: prepared.caseHandle,
    ...(modelReview === undefined ? {} : { modelReview }),
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await preview.close();
  };
  context.after(close);
  const bootstrapResponse = await http(preview.url, "/api/bootstrap");
  assert.equal(bootstrapResponse.status, 200);
  const bootstrap: { csrfToken: string; evidenceUploadEnabled: boolean; modelReviewEnabled?: boolean } = JSON.parse(bootstrapResponse.text);
  const headers = { Origin: preview.url, "Content-Type": "application/json", "X-Context-Overflow-CSRF": bootstrap.csrfToken };
  const post = (path: string, body: unknown, custom: OutgoingHttpHeaders = {}) => http(preview.url, path, "POST", body, { ...headers, ...custom });
  const receipt = await inspectReceipt(store, prepared.caseHandle);
  return { ...preview, close, bootstrap, receipt, store, post };
}

test("model preview is opt-in and preserves the unconfigured bootstrap shape", async (context) => {
  const fixture = await setup(context);
  assert.deepEqual(fixture.bootstrap, { csrfToken: fixture.bootstrap.csrfToken, evidenceUploadEnabled: false });
  for (const route of ["/api/model-review", "/api/model-decision"]) {
    assert.equal((await fixture.post(route, { binding: fixture.receipt.binding })).status, 404);
    assert.equal((await http(fixture.url, route)).status, 404);
  }
});

test("configured model preview forwards only validated bindings and explicit advice decisions, preserves the full catalog, and closes once", async (context) => {
  const refreshes: unknown[] = [];
  const decisions: unknown[] = [];
  let closeCount = 0;
  let reply: unknown;
  const fixture = await setup(context, {
    async refresh(input) { refreshes.push(input); return reply; },
    async decide(input, selection) { decisions.push({ input, selection }); return reply; },
    close() { closeCount += 1; },
  });
  const binding = fixture.receipt.binding;
  const adviceId = randomUUID();
  reply = {
    schemaVersion: 1, adviceId,
    result: {
      binding: { promptDigest: binding.payloadDigest, reviewGeneration: binding.generation, reviewRevision: binding.revision },
      status: "ready", action: "recommend-model", recommendedModelId: "model-b",
      inputTokens: { count: 100, tokenizer: { method: "estimate" } }, reasons: ["Synthetic recommendation"],
    },
    availableModels: [
      { id: "model-a", name: "Current model", enabled: true },
      { id: "model-b", name: "Suggested model", enabled: true },
      { id: "not-curated", name: "Another host model", enabled: true },
      { id: "disabled", name: "Disabled host model", enabled: false },
    ],
    catalogStatus: "available", observedCurrentModelId: "model-a", policyVersion: "synthetic-v1",
    currentContextWindowTokens: 128_000,
    currentModelCostPerMillionTokens: 5, recommendedModelCostPerMillionTokens: 0.5,
    facts: [{ id: "synthetic", detected: true, reason: "Synthetic fact" }],
    decision: "pending", canAccept: true, message: "Synthetic controller only; no real host model was changed.",
  };
  assert.equal(fixture.bootstrap.modelReviewEnabled, true);
  const before = fixture.store.snapshotJournals();
  const refresh = await fixture.post("/api/model-review", { binding });
  assert.equal(refresh.status, 200, refresh.text);
  assert.deepEqual(JSON.parse(refresh.text), reply);
  assert.deepEqual(refreshes, [{ binding }]);
  for (const choice of ["accept", "reject"] as const) {
    const response = await fixture.post("/api/model-decision", { binding, adviceId, choice });
    assert.equal(response.status, 200, response.text);
    assert.deepEqual(JSON.parse(response.text), reply);
  }
  assert.deepEqual(decisions, ["accept", "reject"].map((choice) => ({ input: { binding }, selection: { adviceId, choice } })));
  assert.deepEqual(fixture.store.snapshotJournals(), before, "Model endpoints must not record receipt approval or send a payload");
  const largeReply = { ...(reply as object), availableModels: Array.from({ length: 10_000 }, (_, index) => ({
    id: `provider/model-${index}`, name: `Uncurated host model ${index}`, enabled: index % 2 === 0,
  })) };
  reply = largeReply;
  const large = await fixture.post("/api/model-review", { binding });
  assert.equal(large.status, 200, "The full host roster must not be limited to a receipt page");
  assert.deepEqual(JSON.parse(large.text), largeReply);
  assert.equal(closeCount, 0);
  await fixture.close();
  assert.equal(closeCount, 1);
});

test("model endpoints reject forged envelopes and unauthenticated requests before calling the controller", async (context) => {
  let calls = 0;
  const fixture = await setup(context, {
    async refresh() { calls += 1; return {}; },
    async decide() { calls += 1; return {}; },
    close() {},
  });
  const binding = fixture.receipt.binding;
  const decision = { binding, adviceId: randomUUID(), choice: "accept" };
  for (const input of [{}, { binding: {} }, { binding, prompt: "forged" }, { binding, modelId: "injected" }, decision]) {
    assert.equal((await fixture.post("/api/model-review", input)).status, 400);
  }
  for (const input of [
    { binding }, { ...decision, adviceId: "not-a-uuid" }, { ...decision, choice: "approve" },
    { ...decision, modelId: "injected" }, { ...decision, result: {} }, { ...decision, binding: {} },
  ]) {
    assert.equal((await fixture.post("/api/model-decision", input)).status, 400);
  }
  for (const route of ["/api/model-review", "/api/model-decision"]) {
    const body = route === "/api/model-review" ? { binding } : decision;
    for (const headers of [
      { Origin: undefined }, { Origin: "https://evil.invalid" }, { Host: "evil.invalid" },
      { "X-Context-Overflow-CSRF": undefined }, { "X-Context-Overflow-CSRF": "wrong" },
      { "Sec-Fetch-Site": "cross-site" },
    ]) {
      assert.equal((await fixture.post(route, body, headers)).status, 403);
    }
    assert.equal((await http(fixture.url, route)).status, 404);
    assert.equal((await fixture.post(route, body, { "Content-Type": "text/plain" })).status, 415);
    assert.equal((await fixture.post(`${route}?modelId=injected`, body)).status, 404);
  }
  assert.equal(calls, 0);
});

test("model controller failures remain generic even for typed review errors", async (context) => {
  const privateDetail = "PRIVATE_HOST_ERROR synthetic prompt and path";
  const fixture = await setup(context, {
    async refresh() { throw new Error(privateDetail); },
    async decide() { throw new ReviewError("invalid-request", privateDetail); },
    close() {},
  });
  const failed = await fixture.post("/api/model-review", { binding: fixture.receipt.binding });
  assert.equal(failed.status, 500);
  assert.equal(failed.text.includes(privateDetail), false);
  const rejected = await fixture.post("/api/model-decision", { binding: fixture.receipt.binding, adviceId: randomUUID(), choice: "accept" });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.text.includes(privateDetail), false);
  assert.equal(JSON.parse(rejected.text).error.code, "model-review-failed");
});

test("configured preview cannot approve or mutate context during a model decision", async (context) => {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const fixture = await setup(context, {
    async refresh() { return {}; },
    async decide() { entered(); await pending; return {}; },
    close() { release(); },
  });
  const binding = fixture.receipt.binding;
  const before = fixture.store.snapshotJournals();
  const decision = fixture.post("/api/model-decision", { binding, adviceId: randomUUID(), choice: "accept" });
  await started;
  try {
    for (const route of ["/api/decision", "/api/reprepare", "/api/reopen", "/api/model-review", "/api/evidence"]) {
      assert.equal((await fixture.post(route, { binding, choice: "approve" })).status, 409);
    }
    assert.deepEqual(fixture.store.snapshotJournals(), before);
  } finally { release(); }
  assert.equal((await decision).status, 200);
  assert.equal((await fixture.post("/api/receipt", {})).status, 200);
});