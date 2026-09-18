import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { z } from "zod";
import { CopilotAdapter, COPILOT_MEASUREMENT_SUPPORT } from "../apps/plugin/dist/index.js";
import type { CopilotMeasuredResult } from "../apps/plugin/dist/index.js";
import { WorkerOutputSchema } from "../apps/plugin/dist/worker-contracts.js";

// All events and runtimes below are simulated, not recordings or provider results.
const MODEL = "simulated-transport-model";
const ANSWER = "Simulated answer \0 \u{1f600}\r\n\u001b[31m e\u0301 \u202e\n";
const USAGE = { inputTokens: 103, outputTokens: 17, cacheReadTokens: 41, cacheWriteTokens: 7 };
const MEASURED = { status: "measured", ...USAGE, reason: null } as const;
let nextSimulatedEvent = 0;

function simulatedEvent(type: string, data: unknown, extra: Record<string, unknown> = {}) {
  return {
    type, data, id: `simulated-event-${nextSimulatedEvent++}`,
    parentId: null, timestamp: "2026-09-11T00:00:00.000Z", ...extra,
  };
}

function simulatedMessage(data: Record<string, unknown> = {}) {
  return simulatedEvent("assistant.message", {
    messageId: "simulated-message", apiCallId: "simulated-call", model: MODEL, content: ANSWER, ...data,
  });
}

function simulatedUsage(data: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return simulatedEvent("assistant.usage", {
    model: MODEL, apiCallId: "simulated-call", ...USAGE, finishReason: "stop", ...data,
  }, extra);
}

const simulatedIdle = () => simulatedEvent("session.idle", {});

// A subprocess executes the built transport against in-memory SDK/IPC fakes.
// No SDK client, CLI, auth provider or model is initialized by this harness.
const SIMULATED_TRANSPORT = String.raw`
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import * as path from "node:path";
import * as url from "node:url";
import vm from "node:vm";
import { READ_ONLY_SYSTEM_MESSAGE, TextSchema } from "@context-overflow/core";
import { PLUGIN_LIMITS } from "./apps/plugin/dist/contracts.js";
import { CopilotConfigSchema } from "./apps/plugin/dist/config.js";
import { PluginError } from "./apps/plugin/dist/errors.js";
import * as contracts from "./apps/plugin/dist/worker-contracts.js";
import * as measurement from "./apps/plugin/dist/measurement.js";

const scenarios = JSON.parse(readFileSync(0, "utf8"));
async function load(name, processObject, dependencies) {
  const filename = path.resolve("apps", "plugin", "dist", name + ".js");
  const context = vm.createContext({
    process: processObject, Buffer, AbortController, AbortSignal, DOMException,
    setTimeout, clearTimeout, setImmediate,
  });
  const module = new vm.SourceTextModule(readFileSync(filename, "utf8"), {
    context, identifier: filename,
    initializeImportMeta(meta) { meta.url = url.pathToFileURL(filename).href; },
  });
  await module.link((specifier) => {
    const values = dependencies[specifier];
    assert.ok(values, "Unexpected simulated dependency: " + specifier);
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
  });
  await module.evaluate();
  return module.namespace;
}

async function simulateWorker(scenario) {
  const finished = Promise.withResolvers();
  const outputs = [];
  let onEvent;
  let sends = 0;
  let stops = 0;
  let starts = 0;
  const owner = new EventEmitter();
  Object.assign(owner, {
    connected: true, env: {}, stderr: { write() {} },
    disconnect() { this.connected = false; this.emit("disconnect"); finished.resolve(); },
    send(message, callback) {
      outputs.push(message);
      callback(null);
      if (message.kind === "ready") {
        setImmediate(() => {
          process.nextTick(() => owner.emit("message", { kind: "prompt", text: "Simulated authorized prompt" }));
          if (scenario.adjacentCancel) process.nextTick(() => owner.emit("message", { kind: "cancel" }));
        });
      }
    },
  });
  const simulatedSession = {
    rpc: {
      options: { update: async () => ({ success: true, pluginHookCount: 0 }) },
      mode: { set: async () => ({ mode: "interactive" }) },
      model: { getCurrent: async () => ({ modelId: "simulated-transport-model" }) },
      tools: {
        initializeAndValidate: async () => ({}),
        getCurrentMetadata: async () => ({ tools: [] }),
      },
    },
    async send() {
      sends++;
      for (const event of scenario.events ?? []) onEvent(event);
      if (scenario.cancelAfterEvents) owner.emit("message", { kind: "cancel" });
      if (scenario.sendFailure) throw new Error("PRIVATE_SIMULATED_PROVIDER_FAILURE");
      return "simulated-user-message";
    },
    async abort() {},
  };
  class SimulatedCopilotClient {
    async start() { starts++; }
    async getAuthStatus() { return { isAuthenticated: true, authType: "gh-cli" }; }
    async createSession(options) { onEvent = options.onEvent; return simulatedSession; }
    async forceStop() {
      stops++;
      for (const event of scenario.shutdownEvents ?? []) onEvent(event);
      if (scenario.cancelDuringShutdown) owner.emit("message", { kind: "cancel" });
    }
  }
  await load("copilot-worker", owner, {
    "node:path": path,
    "@github/copilot-sdk": {
      CopilotClient: SimulatedCopilotClient, RuntimeConnection: { forStdio: (options) => options },
    },
    "@context-overflow/core": { READ_ONLY_SYSTEM_MESSAGE, TextSchema },
    "./contracts.js": { PLUGIN_LIMITS }, "./worker-contracts.js": contracts,
  });
  if (scenario.cancelBeforeStart) owner.emit("message", { kind: "cancel" });
  owner.emit("message", {
    kind: "start",
    config: { cliPath: path.resolve("simulated-copilot.exe"), model: "simulated-transport-model", timeoutMs: 1000 },
    directory: path.resolve("simulated-call"),
  });
  let timer;
  try {
    await Promise.race([
      finished.promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Simulated worker did not finish")), 2000); }),
    ]);
  } finally { clearTimeout(timer); }
  return { outputs, sends, stops, starts };
}

async function simulateAdapter(scenario) {
  const controller = new AbortController();
  const child = new EventEmitter();
  let closed = false;
  let sends = 0;
  let spawns = 0;
  const close = () => {
    if (closed) return;
    closed = true;
    child.connected = false;
    child.exitCode = scenario.exitCode ?? 0;
    child.emit("close", child.exitCode, null);
  };
  Object.assign(child, {
    connected: true, exitCode: null, stderr: new EventEmitter(),
    kill() { close(); return true; },
    send(message, callback) {
      callback(null);
      if (message.kind === "start") setImmediate(() => child.emit("message", { kind: "ready" }));
      if (message.kind === "prompt") {
        sends++;
        setImmediate(() => {
          for (const output of scenario.outputs) child.emit("message", output);
          if (scenario.diagnostics) child.stderr.emit("data", Buffer.from(scenario.diagnostics));
          if (scenario.lateCancel) controller.abort(new DOMException("Simulated late cancellation", "AbortError"));
          setImmediate(close);
        });
      }
      if (message.kind === "cancel") setImmediate(close);
    },
  });
  const namespaces = await load("copilot", { execPath: process.execPath, env: {} }, {
    "node:child_process": { spawn() { spawns++; return child; } },
    "node:fs/promises": {
      async mkdir() {}, async mkdtemp() { return path.resolve("simulated-call"); },
      async rm() {
        if (scenario.cancelOnRemoval) controller.abort(new DOMException("Simulated cleanup cancellation", "AbortError"));
      },
    },
    "node:os": { tmpdir: () => process.cwd() }, "node:path": path, "node:url": url,
    "@context-overflow/intake": { LocalFileScope: { open: async () => ({ async file() {} }) } },
    "./config.js": { CopilotConfigSchema }, "./errors.js": { PluginError },
    "./worker-contracts.js": contracts, "./contracts.js": { PLUGIN_LIMITS }, "./measurement.js": measurement,
  });
  const adapter = new namespaces.CopilotAdapter({
    cliPath: path.resolve("simulated-copilot.exe"), model: "simulated-transport-model", timeoutMs: 1000,
  });
  try {
    const result = await adapter.runMeasured(async () => "Simulated authorized prompt", controller.signal);
    return { ok: true, result, sends, spawns };
  } catch (error) {
    return { ok: false, code: typeof error.code === "string" ? error.code : error.name, sends, spawns };
  }
}
const results = [];
for (const scenario of scenarios) {
  results.push(await (scenario.adapter ? simulateAdapter(scenario) : simulateWorker(scenario)));
}
process.stdout.write(JSON.stringify(results));
`;

const WorkerSimulationSchema = z.object({
  outputs: z.array(WorkerOutputSchema), sends: z.number(), stops: z.number(), starts: z.number(),
});
type WorkerSimulation = z.infer<typeof WorkerSimulationSchema>;

function simulate(scenarios: Record<string, unknown>[]): unknown {
  const child = spawnSync(process.execPath, [
    "--experimental-vm-modules", "--input-type=module", "-e", SIMULATED_TRANSPORT,
  ], { encoding: "utf8", input: JSON.stringify(scenarios), timeout: 15_000, maxBuffer: 2 * 1024 * 1024 });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.signal, null);
  return JSON.parse(child.stdout);
}

function workerResult(simulation: WorkerSimulation) {
  assert.equal(simulation.sends, 1);
  assert.equal(simulation.stops, 1);
  const terminal = simulation.outputs.filter((output) => output.kind !== "ready");
  assert.equal(terminal.length, 1, "Exactly one terminal worker output is permitted.");
  const result = terminal[0];
  assert.ok(result?.kind === "result", JSON.stringify(result));
  return result;
}

function unavailable(reason: string) {
  return {
    status: "unavailable", inputTokens: null, outputTokens: null,
    cacheReadTokens: null, cacheWriteTokens: null, reason,
  };
}

test("simulated assistant usage is copied once; cache omissions, ambiguous events and session totals are never estimates", () => {
  const usage = simulatedUsage({ duration: 900, cost: 12, copilotUsage: { totalNanoAiu: 999_999 } });
  const noCacheUsage = simulatedUsage({ cacheReadTokens: undefined, cacheWriteTokens: undefined });
  const cases = [
    { name: "one reported event", events: [usage], expected: MEASURED },
    { name: "identical event replay", events: [usage, usage], expected: MEASURED },
    { name: "zero is a reported value", events: [simulatedUsage({
      inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    })], expected: { ...MEASURED, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } },
    { name: "no usage", events: [], expected: unavailable("assistant-usage-missing") },
    { name: "session accounting only", events: [
      simulatedEvent("session.usage_info", { currentTokens: 999, messagesLength: 2, tokenLimit: 1000 }),
      simulatedEvent("session.usage_checkpoint", { totalNanoAiu: 999_999 }),
      simulatedEvent("session.shutdown", { modelMetrics: { [MODEL]: { usage: { ...USAGE, inputTokens: 888 } } } }),
    ], expected: unavailable("assistant-usage-missing") },
    { name: "session accounting is not added to call usage", events: [
      usage, simulatedEvent("session.usage_info", { currentTokens: 999, messagesLength: 2, tokenLimit: 1000 }),
      simulatedEvent("session.usage_checkpoint", { totalNanoAiu: 999_999 }),
    ], expected: MEASURED },
    { name: "second event for same completion", events: [usage, simulatedUsage()], expected: unavailable("assistant-usage-ambiguous") },
    { name: "conflicting replay", events: [usage, { ...usage, data: { ...usage.data as object, inputTokens: 104 } }],
      expected: unavailable("assistant-usage-ambiguous") },
    { name: "no correlation", events: [simulatedUsage({ apiCallId: undefined })], expected: unavailable("assistant-usage-unattributed") },
    { name: "missing message correlation", events: [usage], message: simulatedMessage({ apiCallId: undefined }),
      expected: unavailable("assistant-usage-unattributed") },
    { name: "input missing", events: [simulatedUsage({ inputTokens: undefined })], expected: unavailable("assistant-usage-incomplete") },
    { name: "output missing", events: [simulatedUsage({ outputTokens: undefined })], expected: unavailable("assistant-usage-incomplete") },
    { name: "cache read missing", events: [simulatedUsage({ cacheReadTokens: undefined })],
      expected: { ...MEASURED, cacheReadTokens: null } },
    { name: "cache write missing", events: [simulatedUsage({ cacheWriteTokens: undefined })],
      expected: { ...MEASURED, cacheWriteTokens: null } },
    { name: "both cache counts missing", events: [noCacheUsage], expected: { ...MEASURED, cacheReadTokens: null, cacheWriteTokens: null } },
    { name: "identical replay without cache counts", events: [noCacheUsage, noCacheUsage],
      expected: { ...MEASURED, cacheReadTokens: null, cacheWriteTokens: null } },
    { name: "input and caches missing", events: [simulatedUsage({
      inputTokens: undefined, cacheReadTokens: undefined, cacheWriteTokens: undefined,
    })], expected: unavailable("assistant-usage-incomplete") },
    { name: "partial event is not repaired by another", events: [
      simulatedUsage({ outputTokens: undefined }), simulatedUsage(),
    ], expected: unavailable("assistant-usage-ambiguous") },
    { name: "negative", events: [simulatedUsage({ inputTokens: -1 })], expected: unavailable("assistant-usage-invalid") },
    { name: "fraction", events: [simulatedUsage({ inputTokens: 0.5 })], expected: unavailable("assistant-usage-invalid") },
    { name: "unsafe integer", events: [simulatedUsage({ inputTokens: Number.MAX_SAFE_INTEGER + 1 })],
      expected: unavailable("assistant-usage-invalid") },
    { name: "nonfinite", events: [simulatedUsage({ inputTokens: Number.POSITIVE_INFINITY })], expected: unavailable("assistant-usage-invalid") },
    { name: "no event identity", events: [simulatedUsage({}, { id: undefined })], expected: unavailable("assistant-usage-invalid") },
    { name: "unbounded identity", events: [simulatedUsage({ apiCallId: "x".repeat(513) })], expected: unavailable("assistant-usage-invalid") },
    { name: "invalid accounting cannot recover", events: [simulatedUsage({ outputTokens: null }), simulatedUsage()],
      expected: unavailable("assistant-usage-invalid") },
    { name: "null cache count is not an omitted SDK field", events: [simulatedUsage({ cacheReadTokens: null })],
      expected: unavailable("assistant-usage-invalid") },
    { name: "invalid cache count", events: [simulatedUsage({ cacheWriteTokens: -1 })], expected: unavailable("assistant-usage-invalid") },
  ];
  const results = z.array(WorkerSimulationSchema).parse(simulate(cases.map((item) => ({
    events: [...item.events, item.message ?? simulatedMessage({ outputTokens: 999_999 }), simulatedIdle()],
  }))));
  for (const [index, item] of cases.entries()) {
    const result = workerResult(results[index]!);
    assert.deepEqual(result.usage, item.expected, item.name);
    assert.equal(result.text, ANSWER, item.name);
    assert.equal(result.effectiveModel, MODEL);
    assert.equal(result.providerInferenceMs, null);
    assert.deepEqual(Object.keys(result).sort(), ["effectiveModel", "kind", "providerInferenceMs", "text", "usage"]);
  }
});

test("simulated complete SDK chunks preserve exact content without inserted separators", () => {
  const parts = ["Simulated \0\r\n", "\u{1f600}e\u0301\u202e"];
  const events = [
    simulatedEvent("assistant.turn_start", { turnId: "simulated-turn", model: MODEL }),
    ...parts.map((content, chunkIndex) => simulatedMessage({
      messageId: `simulated-chunk-${chunkIndex}`, content, chunkIndex, chunkCount: parts.length,
    })),
    simulatedUsage(),
    simulatedEvent("assistant.turn_end", { turnId: "simulated-turn", model: MODEL }),
    simulatedIdle(),
  ];
  const result = workerResult(z.array(WorkerSimulationSchema).parse(simulate([{ events }]))[0]!);
  assert.equal(result.text, parts.join(""));
  assert.deepEqual(result.usage, MEASURED);
});

test("simulated incomplete, duplicate, failed, filtered and cancelled responses produce no measured success", () => {
  const message = simulatedMessage();
  const idle = simulatedIdle();
  const valid = [message, simulatedUsage(), idle];
  const cases: { name: string; events: unknown[]; [key: string]: unknown }[] = [
    { name: "duplicate message", events: [message, message, simulatedUsage(), idle] },
    { name: "unattributed second message", events: [message, simulatedMessage({ messageId: "simulated-second" }), idle] },
    { name: "duplicate idle", events: [...valid, idle] },
    { name: "post-idle message", events: [...valid, simulatedMessage()] },
    { name: "post-idle usage", events: [...valid, simulatedUsage()] },
    { name: "partial delta", events: [
      simulatedEvent("assistant.message_delta", { messageId: "simulated-message", deltaContent: ANSWER }),
      simulatedUsage(), idle,
    ] },
    { name: "orphan delta", events: [
      simulatedEvent("assistant.message_delta", { messageId: "simulated-orphan", deltaContent: "partial" }), ...valid,
    ] },
    { name: "missing final chunk", events: [simulatedMessage({ chunkCount: 2, chunkIndex: 0 }), simulatedUsage(), idle] },
    { name: "duplicate chunk", events: [
      simulatedMessage({ chunkCount: 2, chunkIndex: 0 }),
      simulatedMessage({ chunkCount: 2, chunkIndex: 0, messageId: "simulated-second" }), idle,
    ] },
    { name: "out of order chunk", events: [simulatedMessage({ chunkCount: 2, chunkIndex: 1 }), idle] },
    { name: "chunk without call identity", events: [simulatedMessage({ chunkCount: 2, chunkIndex: 0, apiCallId: undefined }), idle] },
    { name: "chunk from another call", events: [
      simulatedMessage({ chunkCount: 2, chunkIndex: 0 }),
      simulatedMessage({ chunkCount: 2, chunkIndex: 1, messageId: "simulated-second", apiCallId: "simulated-other" }), idle,
    ] },
    { name: "missing turn end", events: [
      simulatedEvent("assistant.turn_start", { turnId: "simulated-turn", model: MODEL }), ...valid,
    ] },
    { name: "extra assistant turn", events: [
      simulatedEvent("assistant.turn_start", { turnId: "simulated-turn", model: MODEL }),
      simulatedEvent("assistant.turn_start", { turnId: "simulated-other", model: MODEL }), ...valid,
    ] },
    { name: "wrong usage model", events: [message, simulatedUsage({ model: "unapproved-model" }), idle] },
    { name: "multiple root calls within one turn and dispatch", events: [
      simulatedEvent("assistant.turn_start", { turnId: "simulated-turn", model: MODEL }),
      simulatedUsage(), simulatedUsage({ apiCallId: "simulated-other-call" }),
      simulatedMessage({ apiCallId: "simulated-other-call" }),
      simulatedEvent("model.call_finished", { outcome: "success", turnId: "simulated-turn" }),
      simulatedEvent("assistant.turn_end", { turnId: "simulated-turn", model: MODEL }), idle,
    ] },
    { name: "message from another observed call", events: [simulatedUsage({ apiCallId: "simulated-other-call" }), message, idle] },
    { name: "wrong turn model", events: [
      simulatedEvent("assistant.turn_start", { turnId: "simulated-turn", model: "unapproved-model" }), ...valid,
    ] },
    { name: "wrong message model", events: [simulatedMessage({ model: "unapproved-model" }), simulatedUsage(), idle] },
    { name: "background usage", events: [message, simulatedUsage({ initiator: "mcp-sampling" }), idle] },
    { name: "subagent usage", events: [message, simulatedUsage({}, { agentId: "simulated-subagent" }), idle] },
    { name: "auto usage", events: [message, simulatedUsage({ isAuto: true }), idle] },
    { name: "malformed auto usage", events: [message, simulatedUsage({ isAuto: "false" }), idle] },
    { name: "truncated usage", events: [message, simulatedUsage({ finishReason: "length" }), idle] },
    { name: "filtered usage", events: [message, simulatedUsage({ contentFilterTriggered: true }), idle] },
    { name: "malformed filter status", events: [message, simulatedUsage({ contentFilterTriggered: null }), idle] },
    { name: "provider error", events: [
      message, simulatedUsage(), simulatedEvent("session.error", { message: "PRIVATE_SIMULATED_PROVIDER_ERROR" }), idle,
    ] },
    { name: "failed model call", events: [message, simulatedUsage(), simulatedEvent("model.call_failure", {
      model: MODEL, apiCallId: "simulated-call", errorMessage: "PRIVATE_SIMULATED_FAILURE",
    }), idle] },
    { name: "failed dispatch", events: [
      message, simulatedUsage(), simulatedEvent("model.call_finished", { outcome: "error" }), idle,
    ] },
    { name: "aborted idle", events: [message, simulatedUsage(), simulatedEvent("session.idle", { aborted: true })] },
    { name: "abort event", events: [message, simulatedUsage(), simulatedEvent("abort", { reason: "user_initiated" }), idle] },
    { name: "send failed after terminal events", events: valid, sendFailure: true },
    { name: "cancel after terminal events", events: valid, cancelAfterEvents: true },
    { name: "cancel during shutdown", events: valid, cancelDuringShutdown: true },
    { name: "duplicate idle during shutdown", events: valid, shutdownEvents: [idle] },
    { name: "late error during shutdown", events: valid, shutdownEvents: [
      simulatedEvent("session.error", { message: "PRIVATE_SIMULATED_LATE_ERROR" }),
    ] },
    { name: "late model change during shutdown", events: valid, shutdownEvents: [
      simulatedEvent("session.model_change", { newModel: "unapproved-model" }),
    ] },
    { name: "oversized final response", events: [simulatedMessage({ content: "x".repeat(65_537) }), simulatedUsage(), idle] },
    { name: "oversized streaming", events: [
      simulatedEvent("assistant.message_delta", { messageId: "simulated-message", deltaContent: "x".repeat(65_537) }), ...valid,
    ] },
  ];
  const results = z.array(WorkerSimulationSchema).parse(simulate(cases));
  for (const [index, item] of cases.entries()) {
    const result = results[index]!;
    assert.equal(result.outputs.filter((output) => output.kind === "result").length, 0, item.name);
    const errors = result.outputs.filter((output) => output.kind === "error");
    assert.equal(errors.length, 1, item.name);
    assert.ok(!JSON.stringify(errors).includes("PRIVATE_"), item.name);
  }
});

test("simulated adjacent IPC cancellation never invokes SDK send on the measured path", () => {
  const [result] = z.array(WorkerSimulationSchema).parse(simulate([{ adjacentCancel: true }]));
  assert.ok(result);
  assert.equal(result.sends, 0);
  assert.equal(result.stops, 1);
  assert.deepEqual(result.outputs.at(-1), { kind: "error", code: "provider-cancelled" });
  const [beforeStart] = z.array(WorkerSimulationSchema).parse(simulate([{ cancelBeforeStart: true }]));
  assert.ok(beforeStart);
  assert.equal(beforeStart.starts, 0);
  assert.equal(beforeStart.sends, 0);
  assert.deepEqual(beforeStart.outputs, [{ kind: "error", code: "provider-cancelled" }]);
});

test("simulated adapter IPC remains provisional through duplicates, invalid accounting, exit and cleanup cancellation", () => {
  const result = { kind: "result", text: ANSWER, effectiveModel: MODEL, usage: MEASURED, providerInferenceMs: null };
  const cases = [
    { name: "complete", outputs: [result], ok: true },
    { name: "optional usage missing", outputs: [{ kind: "result", text: ANSWER, effectiveModel: MODEL }], ok: true },
    { name: "cache counts unavailable", outputs: [{ ...result, usage: { ...MEASURED, cacheReadTokens: null, cacheWriteTokens: null } }], ok: true },
    { name: "duplicate result", outputs: [result, result], ok: false },
    { name: "error after result", outputs: [result, { kind: "error", code: "provider-error" }], ok: false },
    { name: "ready after result", outputs: [result, { kind: "ready" }], ok: false },
    { name: "invalid message after result", outputs: [result, { private: "PRIVATE_SIMULATED_DIAGNOSTIC" }], ok: false },
    { name: "wrong effective model", outputs: [{ ...result, effectiveModel: "unapproved-model" }], ok: false },
    { name: "invented inference time", outputs: [{ ...result, providerInferenceMs: 900 }], ok: false },
    { name: "partial measured counts", outputs: [{ ...result, usage: { ...MEASURED, inputTokens: null } }], ok: false },
    { name: "unknown reason", outputs: [{ ...result, usage: unavailable("PRIVATE_SIMULATED_DIAGNOSTIC") }], ok: false },
    { name: "unsafe count", outputs: [{ ...result, usage: { ...MEASURED, inputTokens: Number.MAX_SAFE_INTEGER + 1 } }], ok: false },
    { name: "nonzero exit after result", outputs: [result], exitCode: 1, ok: false },
    { name: "late cancellation", outputs: [result], lateCancel: true, ok: false },
    { name: "cancellation during directory removal", outputs: [result], cancelOnRemoval: true, ok: false },
    { name: "late diagnostic overflow", outputs: [result], diagnostics: "x".repeat(65_537), ok: false },
  ];
  const results = z.array(z.object({
    ok: z.boolean(), code: z.string().optional(), sends: z.number(), spawns: z.number(),
    result: z.object({
      text: z.string(), effectiveModel: z.string(), usage: z.unknown(), providerInferenceMs: z.null(),
    }).optional(),
  })).parse(simulate(cases.map((item) => ({ ...item, adapter: true }))));
  for (const [index, item] of cases.entries()) {
    assert.equal(results[index]?.ok, item.ok, item.name);
    assert.equal(results[index]?.sends, 1, item.name);
    assert.equal(results[index]?.spawns, 1, item.name);
    if (item.ok) assert.equal(results[index]?.result?.text, ANSWER);
  }
  assert.deepEqual(results[0]?.result?.usage, MEASURED);
  assert.deepEqual(results[1]?.result?.usage, unavailable("assistant-usage-missing"));
  assert.deepEqual(results[2]?.result?.usage, { ...MEASURED, cacheReadTokens: null, cacheWriteTokens: null });
});

async function simulatedStdioRuntime(context: TestContext, events: unknown[]) {
  const directory = await mkdtemp(".eval-transport-simulated-");
  context.after(() => rm(directory, { recursive: true, force: true }));
  const cliPath = resolve(directory, "simulated-copilot.js");
  await writeFile(cliPath, String.raw`
// Simulated stdio RPC peer only: no provider, credentials or network access.
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const events = ${JSON.stringify(events)};
const capture = join(dirname(fileURLToPath(import.meta.url)), "simulated-capture.jsonl");
let sessionId;
let model;
let buffer = Buffer.alloc(0);
function frame(message) {
  const body = Buffer.from(JSON.stringify(message));
  return Buffer.concat([Buffer.from("Content-Length: " + body.length + "\r\n\r\n"), body]);
}
function handle(request) {
  appendFileSync(capture, JSON.stringify({ method: request.method, params: request.params }) + "\n");
  if (request.id === undefined) return;
  let result = {};
  switch (request.method) {
    case "connect": result = { protocolVersion: 3 }; break;
    case "auth.getStatus": result = { isAuthenticated: true, authType: "gh-cli" }; break;
    case "session.create": sessionId = request.params.sessionId; model = request.params.model; result = { sessionId }; break;
    case "session.options.update": result = { success: true, pluginHookCount: 0 }; break;
    case "session.mode.set": result = { mode: "interactive" }; break;
    case "session.model.getCurrent": result = { modelId: model }; break;
    case "session.tools.initializeAndValidate": break;
    case "session.tools.getCurrentMetadata": result = { tools: [] }; break;
    case "session.send": result = { messageId: "simulated-user-message" }; break;
    case "session.abort": break;
    default:
      process.stdout.write(frame({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Simulated unsupported method" } }));
      return;
  }
  const frames = [frame({ jsonrpc: "2.0", id: request.id, result })];
  if (request.method === "session.send") {
    for (const event of events) {
      frames.push(frame(event.rpcMethod
        ? { jsonrpc: "2.0", method: event.rpcMethod, params: { sessionId, ...event.params } }
        : { jsonrpc: "2.0", method: "session.event", params: { sessionId, event } }));
    }
  }
  process.stdout.write(Buffer.concat(frames));
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())[1]);
    if (buffer.length < end + 4 + length) return;
    const request = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString());
    buffer = buffer.subarray(end + 4 + length);
    handle(request);
  }
});
process.stdin.on("end", () => process.exit(0));
`);
  return {
    adapter: new CopilotAdapter({ cliPath, model: MODEL, timeoutMs: 60_000 }),
    capture: async () => z.array(z.object({
      method: z.string(), params: z.record(z.string(), z.unknown()).optional(),
    })).parse((await readFile(join(directory, "simulated-capture.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line))),
  };
}

test("real pinned SDK with a simulated stdio peer reports actual event fields, never provider-inference time or costs", async (context) => {
  const fake = await simulatedStdioRuntime(context, [
    simulatedEvent("assistant.turn_start", { turnId: "simulated-turn", model: MODEL }),
    simulatedEvent("assistant.message_delta", { messageId: "simulated-message", deltaContent: ANSWER }),
    simulatedMessage(), simulatedUsage({ duration: 43, timeToFirstTokenMs: 3, cost: 5 }),
    simulatedEvent("assistant.turn_end", { turnId: "simulated-turn", model: MODEL }), simulatedIdle(),
  ]);
  const result = await fake.adapter.runMeasured(async () => "Simulated authorized prompt \0\r\n\u{1f600}", new AbortController().signal);
  assert.deepEqual(result, { text: ANSWER, effectiveModel: MODEL, usage: MEASURED, providerInferenceMs: null });
  const capture = await fake.capture();
  assert.equal(capture.filter((row) => row.method === "session.create").length, 1);
  assert.equal(capture.filter((row) => row.method === "session.model.getCurrent").length, 2, "Preflight and post-idle FIFO RPC fence both verify the exact model.");
  const sends = capture.filter((row) => row.method === "session.send");
  assert.equal(sends.length, 1);
  assert.equal(sends[0]?.params?.prompt, "Simulated authorized prompt \0\r\n\u{1f600}");
  assert.deepEqual(Object.keys(sends[0]?.params ?? {}).sort(), ["prompt", "sessionId"]);
});

test("real pinned SDK with a simulated stdio peer preserves unavailable usage and the inclusive 64 KiB response bound", async (context) => {
  const text = "\0\r\n\u{1f600}" + "x".repeat(65_536 - 7);
  assert.equal(Buffer.byteLength(text), 65_536);
  const fake = await simulatedStdioRuntime(context, [simulatedMessage({ content: text }), simulatedIdle()]);
  const result = await fake.adapter.runMeasured(async () => "Simulated authorized prompt", new AbortController().signal);
  assert.equal(result.text, text);
  assert.deepEqual(result.usage, unavailable("assistant-usage-missing"));
});

test("real pinned SDK with a simulated stdio peer preserves absent cache counters as null with measured input/output", async (context) => {
  const fake = await simulatedStdioRuntime(context, [
    simulatedMessage(), simulatedUsage({ cacheReadTokens: undefined, cacheWriteTokens: undefined }), simulatedIdle(),
  ]);
  const result = await fake.adapter.runMeasured(async () => "Simulated authorized prompt", new AbortController().signal);
  assert.deepEqual(result, {
    text: ANSWER, effectiveModel: MODEL,
    usage: { ...MEASURED, cacheReadTokens: null, cacheWriteTokens: null }, providerInferenceMs: null,
  });
});

test("real pinned SDK with a simulated stdio peer rejects adjacent duplicate and failed terminal events", async (context) => {
  const message = simulatedMessage();
  const idle = simulatedIdle();
  const cases = [
    [message, message, simulatedUsage(), idle],
    [message, simulatedUsage(), idle, idle],
    [message, simulatedUsage(), idle, simulatedEvent("session.error", { message: "PRIVATE_SIMULATED_LATE_FAILURE" })],
    [message, simulatedUsage(), idle,
      simulatedEvent("session.usage_info", { currentTokens: 999, messagesLength: 2, tokenLimit: 1000 }),
      simulatedEvent("session.usage_checkpoint", { totalNanoAiu: 999_999 }), idle],
    [message, simulatedUsage(), idle, { rpcMethod: "session.lifecycle", params: { type: "session.created" } }, idle],
    [message, simulatedUsage(), idle, { rpcMethod: "session.lifecycle", params: { type: "session.created" } },
      simulatedEvent("session.error", { message: "PRIVATE_SIMULATED_ERROR_AFTER_LIFECYCLE" })],
    [message, simulatedUsage(), idle,
      ...Array.from({ length: 12 }, () => ({ rpcMethod: "session.lifecycle", params: { type: "session.created" } })),
      simulatedEvent("session.error", { message: "PRIVATE_SIMULATED_ERROR_AFTER_NOTIFICATION_QUEUE" })],
  ];
  for (const events of cases) {
    const fake = await simulatedStdioRuntime(context, events);
    await assert.rejects(() => fake.adapter.runMeasured(async () => "Simulated authorized prompt", new AbortController().signal));
  }
});

test("run delegates to runMeasured and the reusable settings descriptor makes unsupported controls explicit", async () => {
  const expected: CopilotMeasuredResult = { text: ANSWER, effectiveModel: MODEL, usage: MEASURED, providerInferenceMs: null };
  const signal = new AbortController().signal;
  const prompt = async () => "Simulated authorized prompt";
  let calls = 0;
  class SimulatedAdapter extends CopilotAdapter {
    override async runMeasured(actualPrompt: () => Promise<string>, actualSignal: AbortSignal) {
      assert.equal(actualPrompt, prompt);
      assert.equal(actualSignal, signal);
      calls++;
      return expected;
    }
  }
  const adapter = new SimulatedAdapter({ cliPath: resolve("simulated-unused.exe"), model: MODEL, timeoutMs: 1000 });
  assert.equal(await adapter.run(prompt, signal), ANSWER);
  assert.equal(calls, 1);
  assert.equal(COPILOT_MEASUREMENT_SUPPORT.sdkVersion, "1.0.13");
  assert.equal(COPILOT_MEASUREMENT_SUPPORT.usageEvent, "assistant.usage");
  assert.equal(COPILOT_MEASUREMENT_SUPPORT.providerInferenceMs.status, "unavailable");
  for (const setting of [COPILOT_MEASUREMENT_SUPPORT.seed, COPILOT_MEASUREMENT_SUPPORT.temperature]) {
    assert.equal(setting.status, "provider-controlled");
    assert.equal(setting.value, null);
    assert.equal(setting.reason, "not-exposed-by-sdk");
    assert.ok(Object.isFrozen(setting));
  }
});
