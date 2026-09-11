// Deterministic in-memory IPC ordering test; no provider process or model call.
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CopilotSession } from "@github/copilot-sdk";
import { READ_ONLY_SYSTEM_MESSAGE, TextSchema } from "@context-overflow/core";
import { PLUGIN_LIMITS } from "../../apps/plugin/dist/contracts.js";
import * as contracts from "../../apps/plugin/dist/worker-contracts.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const finished = Promise.withResolvers();
const abortAck = Promise.withResolvers();
const sends = [];
let cancelled = false;
let outcome;
const owner = new EventEmitter();
Object.assign(owner, {
  connected: true,
  env: {},
  stderr: { write() {} },
  disconnect() { this.connected = false; finished.resolve(); },
});
const session = {
  sessionId: "synthetic-session",
  connection: {
    async sendRequest(method, params) {
      sends.push({ method, afterCancellation: cancelled, prompt: params.prompt });
      return { messageId: "synthetic-message" };
    },
  },
  send: CopilotSession.prototype.send,
  rpc: {
    options: { update: async () => ({ success: true, pluginHookCount: 0 }) },
    mode: { set: async () => ({ mode: "interactive" }) },
    model: { getCurrent: async () => ({ modelId: "deterministic-test-model" }) },
    tools: {
      initializeAndValidate: async () => ({}),
      getCurrentMetadata: async () => ({ tools: [] }),
    },
  },
  abort() { cancelled = true; return abortAck.promise; },
};
class MemoryClient {
  async start() {}
  async getAuthStatus() { return { isAuthenticated: true, authType: "gh-cli" }; }
  async createSession() { return session; }
  async forceStop() {}
}
owner.send = (message, callback) => {
  outcome = message;
  callback(null);
  if (message.kind === "ready") {
    setImmediate(() => {
      // Node drains both IPC-style nextTicks before Promise continuations.
      process.nextTick(() => owner.emit("message", { kind: "prompt", text: "Synthetic approved payload" }));
      process.nextTick(() => owner.emit("message", { kind: "cancel" }));
      setImmediate(abortAck.resolve);
    });
  }
};
const context = vm.createContext({
  process: owner, Buffer, AbortController, DOMException, setTimeout, clearTimeout,
});
const dependencies = {
  "node:path": { join },
  "@github/copilot-sdk": { CopilotClient: MemoryClient, RuntimeConnection: { forStdio: (options) => options } },
  "@context-overflow/core": { READ_ONLY_SYSTEM_MESSAGE, TextSchema },
  "./contracts.js": { PLUGIN_LIMITS },
  "./worker-contracts.js": contracts,
};
const filename = join(root, "apps", "plugin", "dist", "copilot-worker.js");
const worker = new vm.SourceTextModule(await readFile(filename, "utf8"), { context, identifier: filename });
await worker.link((specifier) => {
  const values = dependencies[specifier];
  assert.ok(values, `Unexpected worker dependency: ${specifier}`);
  return new vm.SyntheticModule(Object.keys(values), function () {
    for (const [key, value] of Object.entries(values)) this.setExport(key, value);
  }, { context });
});
await worker.evaluate();
owner.emit("message", {
  kind: "start",
  config: { cliPath: join(root, "memory-only-copilot.exe"), model: "deterministic-test-model", timeoutMs: 1000 },
  directory: join(root, "memory-only-call"),
});
await finished.promise;
assert.deepEqual(outcome, { kind: "error", code: "provider-cancelled" });
assert.deepEqual(sends, [], "Already processed cancellation must prevent initiating the actual SDK session.send.");
process.stdout.write("Deterministic adjacent IPC cancellation blocked all SDK sends.\n");
