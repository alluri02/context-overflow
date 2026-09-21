import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { FileSystemStore } from "@context-overflow/retrieval";
import { recordUserDecision } from "@context-overflow/review/interactive";
import { FreshnessSchema, HandoffResultSchema, ReceiptSchema, SourceStatusSchema } from "../apps/plugin/dist/contracts.js";
import { createMcpServer } from "../apps/plugin/dist/server.js";
import type { FreshContextAdapter } from "../apps/plugin/dist/handoff.js";
import { pluginFixture } from "./plugin-helpers.ts";

test("official MCP initialize/list/call validates runtime contracts and bounds with no approval tool or raw-source error echo", async (context) => {
  const fixture = await pluginFixture(context);
  const server = createMcpServer(fixture.runtime, (code) => fixture.errors.push(code));
  const client = new Client({ name: "deterministic-protocol-test", version: "1.0.0" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  context.after(() => client.close());
  context.after(() => server.close());
  await server.connect(right);
  await client.connect(left);
  assert.equal(client.getServerVersion()?.name, "context-overflow");
  const listed = await client.listTools();
  assert.equal(listed.tools.length, 13);
  for (const name of [
    "context_sources", "context_prepare", "context_prepare_scoped", "context_open_review", "context_receipt", "context_facts", "context_inspect",
    "context_retrieve", "context_restore", "context_reprepare", "context_revoke", "context_handoff",
  ]) {
    assert.ok(listed.tools.some((tool) => tool.name === name), name);
  }
  assert.ok(listed.tools.every((tool) => tool.inputSchema.type === "object" && tool.outputSchema?.type === "object"));
  const ids = await client.callTool({ name: "context_sources", arguments: {} });
  assert.deepEqual(SourceStatusSchema.parse(ids.structuredContent).sourceIds, ["selected"]);
  const prepared = await client.callTool({
    name: "context_prepare", arguments: { sourceIds: ["selected"], intent: "diagnose", options: { neighborLines: 0 } },
  });
  assert.equal(prepared.isError, undefined);
  const receipt = ReceiptSchema.parse(prepared.structuredContent);
  assert.equal(receipt.schemaVersion, 2);
  if (receipt.schemaVersion !== 2) throw new Error("Expected a pipeline receipt.");
  assert.ok(!JSON.stringify(prepared).includes("PRIVATE_SOURCE_SENTINEL"));
  const bound = { anchor: receipt.binding.anchorCaseHandle, binding: receipt.binding };
  const freshness = FreshnessSchema.parse((await client.callTool({ name: "context_freshness", arguments: bound })).structuredContent);
  assert.equal(freshness.status, "match");
  assert.equal(freshness.receipt.schemaVersion, 2);
  if (freshness.receipt.schemaVersion !== 2) throw new Error("Expected a pipeline receipt.");
  assert.equal(freshness.receipt.evidenceCoverage.coverage, receipt.evidenceCoverage.coverage);
  for (const request of [
    { name: "context_approve", arguments: { approved: true } },
    { name: "context_prepare", arguments: { sourceIds: ["PRIVATE_RAW_BAD_ID"], paths: ["PRIVATE_RAW_PATH"] } },
    { name: "context_prepare", arguments: { sourceIds: ["selected"], request: "PRIVATE_RAW_".repeat(5000) } },
    { name: "context_receipt", arguments: { anchor: "PRIVATE_RAW_INVALID_ANCHOR" } },
    { name: "context_inspect", arguments: { ...bound, request: { section: "evidence", limit: 101 } } },
    { name: "context_inspect", arguments: { ...bound, binding: { ...bound.binding, revision: 1.2 }, request: { section: "evidence" } } },
    { name: "context_handoff", arguments: { ...bound, decisionId: randomUUID(), prompt: "PRIVATE_RAW_PROMPT" } },
  ]) {
    // A separate untyped protocol client exercises server validation instead of
    // depending on client-side schema preflight.
    const response = await client.callTool(request);
    assert.equal(response.isError, true);
    assert.ok(!JSON.stringify(response).includes("PRIVATE_RAW_"));
    assert.ok(Buffer.byteLength(JSON.stringify(response)) < 1024);
  }
  assert.equal((await client.callTool({ name: "context_receipt", arguments: { anchor: bound.anchor } })).isError, undefined);
});

test("MCP cancellation reaches the in-flight fake provider, releases the busy gate and leaves approval unchanged", async (context) => {
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  let cancelled!: () => void;
  const stopped = new Promise<void>((resolve) => { cancelled = resolve; });
  const fake: FreshContextAdapter = {
    model: "deterministic-protocol-fake",
    async run(prompt, signal) {
      await prompt();
      started();
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => { cancelled(); reject(signal.reason); }, { once: true });
      });
      throw new Error("Unreachable synthetic provider continuation.");
    },
  };
  const fixture = await pluginFixture(context, false, fake);
  const receipt = await fixture.prepare();
  const anchor = receipt.binding.anchorCaseHandle;
  const store = await FileSystemStore.open(fixture.config.value.store, { create: false });
  const approved = await recordUserDecision(store, anchor, receipt.binding, "approve");
  assert.ok(approved.state.decision);
  const server = createMcpServer(fixture.runtime, (code) => fixture.errors.push(code));
  const client = new Client({ name: "deterministic-cancel-test", version: "1.0.0" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  context.after(() => client.close());
  context.after(() => server.close());
  await server.connect(right);
  await client.connect(left);
  const controller = new AbortController();
  const pending = client.callTool({
    name: "context_handoff", arguments: { anchor, binding: approved.binding, decisionId: approved.state.decision.id },
  }, undefined, { signal: controller.signal });
  const rejection = assert.rejects(pending, /abort|cancel/i);
  await entered;
  const busy = await client.callTool({ name: "context_sources", arguments: {} });
  assert.equal(busy.isError, true);
  assert.match(JSON.stringify(busy), /busy/);
  controller.abort(new DOMException("Synthetic client cancellation.", "AbortError"));
  await rejection;
  await stopped;
  await new Promise((resolve) => setImmediate(resolve));
  const after = await client.callTool({ name: "context_receipt", arguments: { anchor } });
  assert.deepEqual(ReceiptSchema.parse(after.structuredContent).binding, approved.binding);
  assert.ok(fixture.errors.includes("cancelled"));
});

test("MCP approved response contains explicitly labeled fake output plus frozen identity, not local roots or diagnostic envelopes", async (context) => {
  const fake: FreshContextAdapter = { model: "deterministic-protocol-fake", async run(prompt) {
    assert.match(await prompt(), /PRIVATE_SOURCE_SENTINEL/);
    return "Deterministic test fake; no model was invoked.";
  } };
  const fixture = await pluginFixture(context, false, fake);
  const receipt = await fixture.prepare();
  const anchor = receipt.binding.anchorCaseHandle;
  const store = await FileSystemStore.open(fixture.config.value.store, { create: false });
  const approved = await recordUserDecision(store, anchor, receipt.binding, "approve");
  assert.ok(approved.state.decision);
  const server = createMcpServer(fixture.runtime, (code) => fixture.errors.push(code));
  const client = new Client({ name: "deterministic-output-test", version: "1.0.0" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  context.after(() => client.close());
  context.after(() => server.close());
  await server.connect(right);
  await client.connect(left);
  const response = await client.callTool({
    name: "context_handoff", arguments: { anchor, binding: approved.binding, decisionId: approved.state.decision.id },
  });
  const parsed = HandoffResultSchema.parse(response.structuredContent);
  assert.equal(parsed.response.text, "Deterministic test fake; no model was invoked.");
  assert.ok(!JSON.stringify(response).includes("PRIVATE_SOURCE_SENTINEL"));
  assert.equal("root" in parsed, false);
  assert.equal("document" in parsed, false);
  assert.equal("usage" in parsed, false);
});
