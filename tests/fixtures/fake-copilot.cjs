// Deterministic protocol fixture only. No provider/network/target-code execution.
const { appendFileSync } = require("node:fs");
const { basename, dirname, join } = require("node:path");
const { randomUUID } = require("node:crypto");
const mode = basename(__filename, ".js").replace(/^fake-/, "");
const capture = join(dirname(__filename), "capture.jsonl");
const record = (value) => appendFileSync(capture, JSON.stringify(value) + "\n");
record({
  kind: "process", pid: process.pid, argv: process.argv.slice(2), cwd: process.cwd(),
  environmentKeys: Object.keys(process.env), home: process.env.COPILOT_HOME, cache: process.env.COPILOT_CACHE_HOME,
});
let buffer = Buffer.alloc(0);
let sessionId;
let model;
function send(message) {
  const body = Buffer.from(JSON.stringify(message));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}
function event(type, data) {
  send({ jsonrpc: "2.0", method: "session.event", params: {
    sessionId, event: { type, data, id: randomUUID(), parentId: null, timestamp: new Date().toISOString() },
  } });
}
function handle(request) {
  record({ kind: "request", ...request });
  if (request.id === undefined) return;
  let result;
  switch (request.method) {
    case "connect":
      if (mode === "hang-start") return;
      result = { protocolVersion: mode === "incompatible" ? 2 : 3 };
      break;
    case "auth.getStatus":
      result = { isAuthenticated: mode !== "unauthenticated", authType: mode === "wrong-auth" ? "api-key" : "gh-cli" };
      break;
    case "session.create":
      sessionId = request.params.sessionId;
      model = request.params.model;
      result = { sessionId };
      break;
    case "session.options.update":
      result = { success: mode !== "patch-failed", ...(mode === "unknown-hooks" ? {} : { pluginHookCount: mode === "hooks" ? 1 : 0 }) };
      break;
    case "session.mode.set":
      result = { mode: "interactive" };
      break;
    case "session.model.getCurrent":
      result = { modelId: mode === "wrong-model" ? "unapproved-model" : model };
      break;
    case "session.tools.initializeAndValidate":
      result = {};
      break;
    case "session.tools.getCurrentMetadata":
      result = { tools: mode === "unknown-tools" ? null : mode === "tools" ? [{ name: "shell" }] : [] };
      break;
    case "session.send":
      result = { messageId: randomUUID() };
      break;
    case "session.abort":
      result = {};
      break;
    default:
      send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Deterministic fixture: unsupported method." } });
      return;
  }
  send({ jsonrpc: "2.0", id: request.id, result });
  if (request.method === "session.send") {
    if (mode === "hang-response") return;
    if (mode === "provider-error") {
      process.stderr.write("PRIVATE_PROVIDER_DIAGNOSTIC_MUST_NOT_ESCAPE\n");
      event("session.error", { errorType: "authentication", message: "PRIVATE_PROVIDER_ERROR_MUST_NOT_ESCAPE" });
    } else if (mode === "oversized") {
      event("assistant.message_delta", { messageId: randomUUID(), deltaContent: "x".repeat(65537) });
    } else if (mode === "tool-attempt") {
      event("tool.execution_start", { toolCallId: randomUUID(), toolName: "shell", arguments: {} });
    } else if (mode === "model-switch") {
      event("session.model_change", { newModel: "unapproved-model" });
    } else if (mode === "empty") {
      event("session.idle", {});
    } else if (mode === "malformed") {
      event("assistant.message", { messageId: randomUUID() });
    } else {
      event("assistant.message", {
        messageId: randomUUID(), model, content: "Deterministic stdio fake response; no model invoked.",
      });
      event("session.idle", {});
    }
  }
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const index = buffer.indexOf("\r\n\r\n");
    if (index < 0) return;
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, index).toString())[1]);
    if (buffer.length < index + 4 + length) return;
    const request = JSON.parse(buffer.subarray(index + 4, index + 4 + length).toString());
    buffer = buffer.subarray(index + 4 + length);
    handle(request);
  }
});
process.stdin.on("end", () => process.exit(0));
