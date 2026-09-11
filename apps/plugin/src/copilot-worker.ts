import { join } from "node:path";
import { CopilotClient, RuntimeConnection } from "@github/copilot-sdk";
import type { CopilotSession, SessionConfig, SessionEvent } from "@github/copilot-sdk";
import { READ_ONLY_SYSTEM_MESSAGE, TextSchema } from "@context-overflow/core";
import type { CopilotConfig } from "./config.js";
import { PLUGIN_LIMITS } from "./contracts.js";
import { AssistantUsageMeasurement, WorkerInputSchema, WorkerOutputSchema, runtimeEnvironment } from "./worker-contracts.js";
import type { WorkerErrorCode, WorkerOutput } from "./worker-contracts.js";

let client: CopilotClient | undefined;
let session: CopilotSession | undefined;
let started = false;
let sent = false;
let finishing: Promise<void> | undefined;
let pendingOutcome: WorkerOutput | undefined;
let outcomeSent = false;
let providePrompt: ((text: string) => void) | undefined;
const cancellation = new AbortController();

function send(message: WorkerOutput): Promise<void> {
  const parsed = WorkerOutputSchema.parse(message);
  return new Promise((resolve, reject) => {
    if (process.send === undefined || !process.connected) {
      reject(new Error("The owning process disconnected."));
      return;
    }
    process.send(parsed, (error: Error | null) => error === null ? resolve() : reject(error));
  });
}

// Check before creating an RPC promise: eager arguments can send after cancel.
async function abortable<T>(operation: () => Promise<T>): Promise<T> {
  cancellation.signal.throwIfAborted();
  let cancel: () => void = () => { throw new Error("Cancellation handler was not installed."); };
  const aborted = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(cancellation.signal.reason);
    cancellation.signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([operation(), aborted]);
  } finally {
    cancellation.signal.removeEventListener("abort", cancel);
  }
}

function finish(outcome: WorkerOutput): Promise<void> {
  if (outcomeSent) return finishing ?? Promise.resolve();
  if (pendingOutcome === undefined || (pendingOutcome.kind === "result" && outcome.kind === "error")) {
    pendingOutcome = outcome;
  }
  cancellation.abort(new DOMException("Ending isolated provider call.", "AbortError"));
  // A result remains provisional until the owned SDK runtime has stopped.
  // Errors/cancellation during shutdown must still invalidate that result.
  finishing ??= Promise.resolve().then(async () => {
    if (pendingOutcome?.kind === "error" && session !== undefined) {
      // Do not wait indefinitely for abort acknowledgement before killing only
      // the SDK-owned stdio runtime. Never attach to a shared/external server.
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          session.abort().catch(() => { process.stderr.write("provider-abort-failed\n"); }),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, 500); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    await client?.forceStop();
    if (process.connected) {
      if (pendingOutcome === undefined) throw new Error("Missing worker outcome.");
      outcomeSent = true;
      await send(pendingOutcome);
      process.disconnect();
    }
  });
  return finishing;
}

function fail(code: WorkerErrorCode): void {
  void finish({ kind: "error", code }).catch(() => {
    process.stderr.write("provider-cleanup-failed\n");
    process.exitCode = 1;
    if (process.connected) process.disconnect();
  });
}

function validIdentity(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512;
}

async function run(config: CopilotConfig, directory: string): Promise<void> {
  let failure: WorkerErrorCode = "provider-startup";
  try {
    const sdk = new CopilotClient({
      mode: "empty",
      connection: RuntimeConnection.forStdio({ path: config.cliPath, env: runtimeEnvironment(directory, process.env) }),
      baseDirectory: join(directory, "home"),
      workingDirectory: join(directory, "work"),
      builtinPluginDirectories: [],
      useLoggedInUser: true,
      logLevel: "none",
    });
    client = sdk;
    await abortable(() => sdk.start());
    failure = "provider-auth";
    const auth = await abortable(() => sdk.getAuthStatus());
    if (!auth.isAuthenticated || auth.authType !== "gh-cli") {
      fail(failure);
      return;
    }
    failure = "provider-isolation";
    let complete!: (text: string) => void;
    const completed = new Promise<string>((resolve) => { complete = resolve; });
    const messages: string[] = [];
    const messageIds = new Set<string>();
    const streamedMessageIds = new Set<string>();
    const usage = new AssistantUsageMeasurement();
    let apiCallId: string | undefined;
    let observedApiCallId: string | undefined;
    const sameApiCall = (id: string | undefined): boolean => {
      if (id === undefined) return true;
      if (observedApiCallId !== undefined && observedApiCallId !== id) return false;
      observedApiCallId = id;
      return true;
    };
    let chunkCount = 1;
    let responseComplete = false;
    let streamedBytes = 0;
    let finalBytes = 0;
    let calls = 0;
    let turnId: string | undefined;
    let turnEnded = false;
    let dispatches = 0;
    const onEvent = (event: SessionEvent) => {
      if (outcomeSent || pendingOutcome?.kind === "error") return;
      if (typeof event !== "object" || event === null || typeof event.type !== "string"
        || typeof event.data !== "object" || event.data === null || Array.isArray(event.data)) {
        fail("provider-protocol");
        return;
      }
      if (event.agentId !== undefined
        || ("parentToolCallId" in event.data && event.data.parentToolCallId !== undefined)) {
        fail("provider-isolation");
        return;
      }
      if (responseComplete && (event.type.startsWith("assistant.") || event.type.startsWith("model.")
        || event.type === "session.idle")) {
        fail("provider-protocol");
        return;
      }
      if (event.type.startsWith("assistant.") && !sent) {
        fail("provider-protocol");
        return;
      }
      if (event.type === "session.error" || event.type === "model.call_failure") {
        fail("provider-error");
      } else if (event.type === "abort" || (event.type === "assistant.idle" && event.data.aborted)) {
        fail("provider-cancelled");
      } else if (event.type === "tool.execution_start" || event.type === "assistant.server_tool_progress"
        || event.type === "assistant.tool_call_delta" || event.type === "external_tool.requested"
        || (event.type === "session.model_change" && event.data.newModel !== config.model)) {
        fail("provider-isolation");
      } else if (event.type === "assistant.turn_start") {
        calls++;
        if (event.data.model !== undefined && event.data.model !== config.model) {
          fail("provider-isolation");
        } else if (calls > 1 || messages.length !== 0 || !validIdentity(event.data.turnId)) {
          fail("provider-protocol");
        } else {
          turnId = event.data.turnId;
        }
      } else if (event.type === "assistant.turn_end") {
        if (event.data.model !== undefined && event.data.model !== config.model) {
          fail("provider-isolation");
        } else if (turnId === undefined || event.data.turnId !== turnId || turnEnded || messages.length !== chunkCount) {
          fail("provider-protocol");
        } else {
          turnEnded = true;
        }
      } else if (event.type === "model.call_finished") {
        dispatches++;
        if (event.data.outcome !== "success") {
          fail("provider-error");
        } else if (dispatches > 1 || !sent || (turnId !== undefined && event.data.turnId !== turnId)) {
          fail("provider-protocol");
        }
      } else if (event.type === "assistant.usage") {
        if (validIdentity(event.data.apiCallId) && !sameApiCall(event.data.apiCallId)) {
          fail("provider-protocol");
        } else if (event.data.model !== config.model || event.data.initiator !== undefined
          || (event.data.isAuto !== undefined && event.data.isAuto !== false)
          || event.data.fusion !== undefined
          || (event.data.interactionType !== undefined && event.data.interactionType !== "conversation-agent"
            && event.data.interactionType !== "conversation-user")) {
          fail("provider-isolation");
        } else if ((event.data.contentFilterTriggered !== undefined && event.data.contentFilterTriggered !== false)
          || (event.data.finishReason !== undefined && event.data.finishReason !== "stop")) {
          fail("provider-protocol");
        } else {
          usage.observe(event);
        }
      } else if (event.type === "assistant.message_delta") {
        if (typeof event.data.deltaContent !== "string" || !validIdentity(event.data.messageId)
          || messageIds.has(event.data.messageId) || turnEnded) {
          fail("provider-protocol");
          return;
        }
        streamedMessageIds.add(event.data.messageId);
        streamedBytes += Buffer.byteLength(event.data.deltaContent);
        if (streamedBytes > PLUGIN_LIMITS.maxProviderOutputBytes || streamedMessageIds.size > PLUGIN_LIMITS.maxProviderOutputBytes) {
          fail("provider-output-limit");
        }
      } else if (event.type === "assistant.message") {
        if ((event.data.toolRequests !== undefined && (!Array.isArray(event.data.toolRequests) || event.data.toolRequests.length !== 0))
          || event.data.serverTools !== undefined
          || (event.data.model !== undefined && event.data.model !== config.model) || !sent
          || event.data.fusion !== undefined || !TextSchema.safeParse(event.data.content).success) {
          fail("provider-isolation");
          return;
        }
        const hasChunks = event.data.chunkCount !== undefined || event.data.chunkIndex !== undefined;
        if (!validIdentity(event.data.messageId) || messageIds.has(event.data.messageId) || turnEnded
          || (event.data.apiCallId !== undefined && !validIdentity(event.data.apiCallId))
          || !sameApiCall(event.data.apiCallId)
          || (hasChunks && (!Number.isSafeInteger(event.data.chunkCount) || !Number.isSafeInteger(event.data.chunkIndex)
            || !validIdentity(event.data.apiCallId) || event.data.chunkIndex !== messages.length
            || event.data.chunkCount! < 1 || event.data.chunkCount! > PLUGIN_LIMITS.maxProviderOutputBytes))) {
          fail("provider-protocol");
          return;
        }
        if (messages.length === 0) {
          apiCallId = event.data.apiCallId;
          chunkCount = event.data.chunkCount ?? 1;
        } else if (!hasChunks || event.data.chunkCount !== chunkCount || event.data.apiCallId !== apiCallId) {
          fail("provider-protocol");
          return;
        }
        if (messages.length >= chunkCount) {
          fail("provider-protocol");
          return;
        }
        finalBytes += Buffer.byteLength(event.data.content);
        if (finalBytes > PLUGIN_LIMITS.maxProviderOutputBytes) {
          fail("provider-output-limit");
          return;
        }
        messageIds.add(event.data.messageId);
        messages.push(event.data.content);
      } else if (event.type === "session.idle" && sent) {
        if (event.data.aborted || (event.data.mode !== undefined && event.data.mode !== "interactive")
          || messages.length !== chunkCount || finalBytes === 0 || (calls !== 0 && !turnEnded)
          || [...streamedMessageIds].some((id) => !messageIds.has(id))) {
          fail("provider-protocol");
        } else {
          responseComplete = true;
          // SDK chunkIndex/chunkCount identify reasoning-boundary chunks of one
          // API response. Do not inject separators or normalize their content.
          complete(messages.join(""));
        }
      }
    };
    const options: SessionConfig = {
      model: config.model, configDirectory: join(directory, "home"), workingDirectory: join(directory, "work"),
      enableConfigDiscovery: false, availableTools: [], excludedTools: ["builtin:*", "mcp:*", "custom:*"], tools: [],
      mcpServers: {}, disabledMcpServers: ["github-mcp-server"], pluginDirectories: [], skillDirectories: [],
      instructionDirectories: [], customAgents: [],
      systemMessage: { mode: "replace", content: READ_ONLY_SYSTEM_MESSAGE },
      skipCustomInstructions: true, enableOnDemandInstructionDiscovery: false, enableFileHooks: false,
      enableHostGitOperations: false, enableSessionStore: false, enableSkills: false, enableSessionTelemetry: false,
      skipEmbeddingRetrieval: true, embeddingCacheStorage: "in-memory", memory: { enabled: false },
      infiniteSessions: { enabled: false }, remoteSession: "off",
      onPermissionRequest: () => { fail("provider-isolation"); return { kind: "reject" }; },
      onAutoModeSwitchRequest: () => { fail("provider-error"); return "no"; },
      onEvent, streaming: true,
    };
    const currentSession = await abortable(() => sdk.createSession(options));
    session = currentSession;
    const patched = await abortable(() => currentSession.rpc.options.update({
      skipCustomInstructions: true, installedPlugins: [], includedBuiltinSkills: [], continueOnAutoMode: false,
      coauthorEnabled: false, manageScheduleEnabled: false, customAgentsLocalOnly: true,
    }));
    if (patched.success !== true || patched.pluginHookCount !== 0) {
      fail(failure);
      return;
    }
    await abortable(() => currentSession.rpc.mode.set({ mode: "interactive" }));
    const model = await abortable(() => currentSession.rpc.model.getCurrent());
    if (model.modelId !== config.model) {
      fail(failure);
      return;
    }
    await abortable(() => currentSession.rpc.tools.initializeAndValidate());
    const tools = await abortable(() => currentSession.rpc.tools.getCurrentMetadata());
    if (!Array.isArray(tools.tools) || tools.tools.length !== 0) {
      fail(failure);
      return;
    }
    const prompt = new Promise<string>((resolve) => { providePrompt = resolve; });
    await abortable(() => send({ kind: "ready" }));
    const text = await abortable(() => prompt);
    cancellation.signal.throwIfAborted();
    failure = "provider-error";
    await abortable(() => {
      sent = true;
      return currentSession.send({ prompt: text });
    });
    const response = await abortable(() => completed);
    // The stdio JSON-RPC dispatcher is FIFO. A response to a new non-inference
    // RPC fences all already queued messages, including non-session notices that
    // a session-event-only counter would miss. Also recheck the effective model.
    const finalModel = await abortable(() => currentSession.rpc.model.getCurrent());
    if (finalModel.modelId !== config.model) {
      fail("provider-isolation");
      return;
    }
    cancellation.signal.throwIfAborted();
    await finish({
      kind: "result", text: response, effectiveModel: model.modelId,
      usage: usage.result(apiCallId), providerInferenceMs: null,
    });
  } catch {
    // SDK diagnostics may contain prompts or authentication details. Only this
    // fixed stage code may cross the worker boundary.
    fail(cancellation.signal.aborted ? "provider-cancelled" : failure);
  }
}

process.on("message", (input: unknown) => {
  if (outcomeSent || pendingOutcome?.kind === "error") return;
  const parsed = WorkerInputSchema.safeParse(input);
  if (!parsed.success) {
    fail("provider-protocol");
    return;
  }
  const message = parsed.data;
  if (message.kind === "cancel") {
    fail("provider-cancelled");
  } else if (message.kind === "start" && !started) {
    started = true;
    void run(message.config, message.directory);
  } else if (message.kind === "prompt" && providePrompt !== undefined && !sent) {
    const resolve = providePrompt;
    providePrompt = undefined;
    resolve(message.text);
  } else {
    fail("provider-protocol");
  }
});
process.once("disconnect", () => fail("provider-cancelled"));
