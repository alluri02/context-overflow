import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { cp, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { FileSystemStore } from "@context-overflow/retrieval";
import { loadPreparedContext } from "@context-overflow/reducer";
import { recordUserDecision } from "@context-overflow/review/interactive";
import { ReceiptSchema } from "../apps/plugin/dist/contracts.js";
import { pluginFixture } from "./plugin-helpers.ts";
import { temporaryDirectory } from "./cli-helpers.ts";

interface FixtureSource {
  id: string;
  displayName: string;
  path: string;
  role: string;
}

interface FixtureScenario {
  id: string;
  task: { text: string };
  sources: FixtureSource[];
  expected: { workflow: string };
}

interface FixtureManifest {
  scenarios: FixtureScenario[];
}

interface AutomaticState {
  stage: string;
  binding: Record<string, unknown>;
  summary: {
    suggestedPrompt: string;
    workflow?: { label: string };
  };
  pipeline?: { projectionDigest: string };
}

interface RuntimeLocator {
  resolveExtensionRuntime(
    extensionDirectory: string,
    importModule: (path: string) => Promise<unknown>,
  ): Promise<unknown>;
}

interface CapturedProviderRow {
  kind?: string;
  method?: string;
  params?: Record<string, unknown>;
}

interface DriverResponse {
  ok: boolean;
  result?: unknown;
  opened?: { canvasId: string; instanceId: string; result: { url?: string } };
  sends?: Array<{ prompt: string; attachments?: Array<{ type: string; path: string; displayName?: string }> }>;
  aborts?: number;
  error?: string;
}

const fixtureRoot = fileURLToPath(new URL("../fixtures/pipeline-pivot/", import.meta.url));

async function loadManifest(): Promise<FixtureManifest> {
  return JSON.parse(await readFile(join(fixtureRoot, "manifest.json"), "utf8")) as FixtureManifest;
}

async function readSource(source: FixtureSource): Promise<string> {
  return readFile(join(fixtureRoot, source.path), "utf8");
}

async function copyBundle(context: TestContext, label: string): Promise<{ directory: string; bundle: string }> {
  const directory = await temporaryDirectory(context);
  const bundle = join(directory, label);
  await cp(new URL("../dist/context-overflow", import.meta.url), bundle, { recursive: true });
  return { directory, bundle };
}

function assertExactBytes(actual: string, expected: string): void {
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  assert.equal(actualBytes.byteLength, expectedBytes.byteLength);
  assert.equal(actualBytes.compare(expectedBytes), 0);
}

function initialSources(scenario: FixtureScenario): FixtureSource[] {
  if (scenario.id === "unit-test-noise") {
    return scenario.sources.filter(({ role }) => role !== "task");
  }
  return scenario.sources.filter(({ role }) => role.startsWith("captured-"));
}

async function inlinePrompt(scenario: FixtureScenario): Promise<string> {
  const sources = await Promise.all(initialSources(scenario).map(async (source) => {
    const content = await readSource(source);
    return `${source.displayName}\n${content}`;
  }));
  return `${scenario.task.text.trim()}\n\n${sources.join("\n\n")}`;
}

async function captureRows(path: string): Promise<CapturedProviderRow[]> {
  try {
    const text = await readFile(path, "utf8");
    if (text.trim().length === 0) return [];
    return text.trim().split("\n").map((line) => JSON.parse(line) as CapturedProviderRow);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

function methodRows(rows: readonly CapturedProviderRow[], method: string): CapturedProviderRow[] {
  return rows.filter((row) => row.kind === "request" && row.method === method);
}

const fakeExtensionSdk = String.raw`export class CanvasError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CanvasError";
    this.code = code;
  }
}

export function createCanvas(options) {
  return options;
}

export async function joinSession(config = {}) {
  const listeners = new Map();
  const state = { sends: [], opened: [], closed: [], logs: [], aborts: 0, canvases: config.canvases || [] };
  const session = {
    sessionId: process.env.CONTEXT_OVERFLOW_TEST_SESSION_ID,
    workspacePath: process.env.CONTEXT_OVERFLOW_HOST_WORKSPACE,
    async send(input) {
      state.sends.push(input.attachments === undefined
        ? { prompt: input.prompt }
        : { prompt: input.prompt, attachments: input.attachments });
    },
    async abort() {
      state.aborts += 1;
    },
    async log(message, options) {
      state.logs.push({ message, options });
    },
    on(name, handler) {
      listeners.set(name, [...(listeners.get(name) || []), handler]);
    },
    rpc: {
      canvas: {
        async open(input) {
          const canvas = state.canvases.find((candidate) => candidate.id === input.canvasId);
          if (!canvas) throw new Error("Unknown fake canvas.");
          const result = await canvas.open({ instanceId: input.instanceId, input: input.input });
          state.opened.push({ canvasId: input.canvasId, instanceId: input.instanceId, result });
          return result;
        },
        async close(input) {
          state.closed.push(input);
        },
      },
    },
  };
  globalThis.__contextOverflowFakeHost = { config, state, session, listeners };
  // Hooks are registered before the join resolves, as with the real SDK.
  const delay = Number(process.env.CONTEXT_OVERFLOW_TEST_JOIN_DELAY_MS || 0);
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  return session;
}
`;

const extensionDriver = String.raw`import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
async function waitFor(predicate) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(10);
  }
  throw new Error("Timed out waiting for the fake host canvas.");
}
function host() {
  const value = globalThis.__contextOverflowFakeHost;
  if (!value) throw new Error("The fake extension host is not ready.");
  return value;
}
function respond(value) {
  process.stdout.write(JSON.stringify(value) + "\n");
}

await import(pathToFileURL(process.env.CONTEXT_OVERFLOW_EXTENSION).href);
await new Promise((resolve) => setImmediate(resolve));
respond({ ok: true, kind: "ready" });

const input = createInterface({ input: process.stdin });
for await (const line of input) {
  try {
    const command = JSON.parse(line);
    if (command.kind === "prompt") {
      const current = host();
      const opened = current.state.opened.length;
      const result = await current.config.hooks.onUserPromptSubmitted({
        prompt: command.prompt,
        workingDirectory: process.env.CONTEXT_OVERFLOW_PROJECT_WORKSPACE || process.cwd(),
      });
      await waitFor(() => current.state.opened.length > opened);
      respond({ ok: true, result, opened: current.state.opened.at(-1) });
    } else if (command.kind === "submit") {
      const result = await host().config.hooks.onUserPromptSubmitted({
        prompt: command.prompt,
        workingDirectory: process.env.CONTEXT_OVERFLOW_PROJECT_WORKSPACE || process.cwd(),
      });
      respond({ ok: true, result });
    } else if (command.kind === "event") {
      const current = host();
      for (const handler of current.listeners.get(command.type) || []) {
        handler({ type: command.type, data: command.data || {} });
      }
      await sleep(50);
      respond({ ok: true, aborts: current.state.aborts });
    } else if (command.kind === "agent-open") {
      const canvas = host().state.canvases.find((candidate) => candidate.id === "context-overflow-paste-review");
      if (!canvas) throw new Error("The fake paste canvas is missing.");
      const result = await canvas.open({ instanceId: "agent-chosen-instance", input: { mode: "automatic-paste" } });
      respond({ ok: true, result });
    } else if (command.kind === "tool") {
      const result = await host().config.hooks.onPreToolUse({
        toolName: command.toolName,
        toolArgs: command.toolArgs,
        workingDirectory: process.env.CONTEXT_OVERFLOW_PROJECT_WORKSPACE || process.cwd(),
      });
      respond({ ok: true, result });
    } else if (command.kind === "cancel") {
      const current = host();
      const opened = current.state.opened.at(-1);
      if (!opened) throw new Error("No fake canvas is open.");
      const canvas = current.state.canvases.find((candidate) => candidate.id === opened.canvasId);
      if (!canvas || !canvas.onClose) throw new Error("The fake canvas has no close handler.");
      await canvas.onClose({ instanceId: opened.instanceId });
      respond({ ok: true });
    } else if (command.kind === "capture") {
      respond({ ok: true, sends: host().state.sends });
    } else if (command.kind === "exit") {
      respond({ ok: true });
      process.exit(0);
    } else {
      throw new Error("Unknown fake driver command.");
    }
  } catch (error) {
    respond({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}
`;

const extensionGuard = String.raw`import { registerHooks } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const bundle = resolve(process.env.CONTEXT_OVERFLOW_TEST_BUNDLE);
const root = pathToFileURL(bundle + sep).href;
const fakeSdk = pathToFileURL(join(bundle, "fake-sdk-extension.mjs")).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@github/copilot-sdk/extension") {
      return { url: fakeSdk, shortCircuit: true };
    }
    const result = next(specifier, context);
    if (!result.url.startsWith("node:") && !result.url.startsWith(root)) {
      throw new Error("External bundle attempted to load a checkout or development dependency.");
    }
    return result;
  },
});
`;

async function startPackagedExtension(
  context: TestContext,
  bundle: string,
  directory: string,
  extraEnvironment: Record<string, string> = {},
): Promise<{ command(input: Record<string, unknown>): Promise<DriverResponse>; close(): Promise<void> }> {
  const fakeSdk = join(bundle, "fake-sdk-extension.mjs");
  const driver = join(bundle, "extension-driver.mjs");
  const guard = join(directory, "extension-guard.mjs");
  const sessionId = `context-overflow-e2e-${randomUUID()}`;
  await writeFile(fakeSdk, fakeExtensionSdk, "utf8");
  await writeFile(driver, extensionDriver, "utf8");
  await writeFile(guard, extensionGuard, "utf8");
  // The packaged extension resolves the machine's own telemetry configuration. Point it at
  // this test's directory so a developer with local telemetry enabled does not accumulate
  // real recordings in their configured audit root every time the suite runs.
  const isolatedConfigHome = join(directory, "telemetry config home");
  await mkdir(isolatedConfigHome, { recursive: true });
  const child = spawn(process.execPath, ["--import", pathToFileURL(guard).href, driver], {
    cwd: directory,
    env: {
      ...process.env,
      HOME: isolatedConfigHome,
      USERPROFILE: isolatedConfigHome,
      LOCALAPPDATA: isolatedConfigHome,
      XDG_CONFIG_HOME: join(isolatedConfigHome, "config"),
      XDG_STATE_HOME: join(isolatedConfigHome, "state"),
      CONTEXT_OVERFLOW_AUDIT_ROOT: "",
      CONTEXT_OVERFLOW_TEST_BUNDLE: bundle,
      CONTEXT_OVERFLOW_EXTENSION: join(bundle, "com.github.copilot", "extensions", "context-overflow", "extension.mjs"),
      CONTEXT_OVERFLOW_HOST_WORKSPACE: join(directory, "host workspace"),
      CONTEXT_OVERFLOW_PROJECT_WORKSPACE: directory,
      CONTEXT_OVERFLOW_TEST_SESSION_ID: sessionId,
      ...extraEnvironment,
    },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  assert.ok(child.stdin);
  assert.ok(child.stdout);
  assert.ok(child.stderr);
  const stdin = child.stdin;
  const lines = createInterface({ input: child.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  const diagnostics: string[] = [];
  child.stderr.on("data", (chunk: Buffer) => diagnostics.push(chunk.toString()));
  let closed = false;
  const next = async (): Promise<DriverResponse & { kind?: string }> => {
    const item = await iterator.next();
    if (item.done) {
      throw new Error(`Packaged extension driver exited: ${diagnostics.join("")}`);
    }
    return JSON.parse(item.value) as DriverResponse & { kind?: string };
  };
  const ready = await next();
  assert.equal(ready.ok, true, ready.error);
  assert.equal(ready.kind, "ready");
  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    if (child.exitCode === null) {
      stdin.write(`${JSON.stringify({ kind: "exit" })}\n`);
      await new Promise<void>((resolve) => child.once("close", () => resolve()));
    }
    lines.close();
  }
  context.after(async () => {
    await close();
    await rm(join(tmpdir(), "context-overflow-paste", sessionId), { recursive: true, force: true });
  });
  return {
    async command(input) {
      if (closed) throw new Error("The packaged extension driver is closed.");
      stdin.write(`${JSON.stringify(input)}\n`);
      return next();
    },
    close,
  };
}

test("packaged extension registration drives all three fixtures through a fake host session", async (context) => {
  const manifest = await loadManifest();
  const traversed = new Set<string>();

  for (const scenario of manifest.scenarios) {
    const { directory, bundle } = await copyBundle(context, `packaged extension ${scenario.id}`);
    const projectWorkspace = join(directory, "project workspace");
    await mkdir(projectWorkspace, { recursive: true });
    for (const source of initialSources(scenario)) {
      await writeFile(join(projectWorkspace, source.displayName), await readSource(source), "utf8");
    }
    let prompt: string;
    const extraEnvironment: Record<string, string> = {
      CONTEXT_OVERFLOW_PROJECT_WORKSPACE: projectWorkspace,
    };
    if (scenario.id === "runtime-gap-conflict") {
      const copilotHome = join(directory, "copilot home");
      const attachmentDirectory = join(copilotHome, "workspaces", "host-session", "attachments");
      const attachmentPath = join(
        attachmentDirectory,
        "pasted-text-9b0c1f2d-4e5a-4b6c-8d7e-0f1a2b3c4d5e.txt",
      );
      const content = await readSource(initialSources(scenario)[0]!);
      await mkdir(attachmentDirectory, { recursive: true });
      await writeFile(attachmentPath, content, "utf8");
      prompt = [
        scenario.task.text.trim(),
        "",
        `Attached file: ${content.split(/\r\n|\n|\r/).length} lines (${attachmentPath})`,
        "",
        "<canvas-context>",
        "- synthetic host context",
        "</canvas-context>",
      ].join("\n");
      extraEnvironment.COPILOT_HOME = copilotHome;
    } else {
      prompt = await inlinePrompt(scenario);
    }

    const driver = await startPackagedExtension(context, bundle, directory, extraEnvironment);
    try {
      const opened = await driver.command({ kind: "prompt", prompt });
      assert.equal(opened.ok, true, opened.error);
      assert.equal((opened.result as { suppressOutput?: boolean } | undefined)?.suppressOutput, true);
      assert.equal((opened.result as { modifiedPrompt?: string } | undefined)?.modifiedPrompt, "");
      assert.equal((opened.result as { additionalContext?: string } | undefined)?.additionalContext, undefined);
      assert.doesNotMatch(JSON.stringify(opened.result), /CONTEXT OVERFLOW|system_reminder|Go ahead with original prompt|Use edited prompt and rescore|Go ahead with edited prompt/);
      assert.ok(opened.opened?.result.url);
      const location = new URL(opened.opened.result.url);
      const token = location.hash.slice(1);
      const page = await fetch(location.origin);
      assert.equal(page.status, 200);
      const pageText = await page.text();
      assert.match(pageText, /displayedState\.binding/);
      assert.match(pageText, /projectionDigest/);
      const getState = async (): Promise<AutomaticState> => {
        const response = await fetch(`${location.origin}/api/state`, {
          headers: { "x-context-overflow-token": token },
        });
        assert.equal(response.status, 200);
        return await response.json() as AutomaticState;
      };
      const post = (path: string, body: Record<string, unknown>) => fetch(`${location.origin}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-context-overflow-token": token,
          origin: location.origin,
        },
        body: JSON.stringify(body),
      });

      const displayed = await getState();
      assert.equal(displayed.stage, "awaiting-decision");
      assert.equal(displayed.summary.workflow?.label, scenario.expected.workflow);
      if (scenario.id === "runtime-gap-conflict") {
        assert.match(displayed.summary.suggestedPrompt, /worker\.ts:18:9/);
        assert.doesNotMatch(displayed.summary.suggestedPrompt, /pasted-text-|canvas-context/);
      }
      const beforeDecision = await driver.command({ kind: "capture" });
      assert.deepEqual(beforeDecision.sends, []);

      if (scenario.id === "unit-test-noise") {
        const stale = await post("/api/continue", {
          binding: displayed.binding,
          projectionDigest: `sha256:${"0".repeat(64)}`,
        });
        assert.equal(stale.status, 422);
        assert.match(await stale.text(), /stale|changed|refresh/i);
        assert.deepEqual((await driver.command({ kind: "capture" })).sends, []);
      }

      let accepted = displayed;
      if (scenario.id === "ci-noise-gap") {
        const followUp = scenario.sources.find(({ role }) => role === "follow-up-capture");
        assert.ok(followUp);
        const updated = await post("/api/evidence", { content: await readSource(followUp) });
        assert.equal(updated.status, 200);
        accepted = await updated.json() as AutomaticState;
        assert.equal(accepted.stage, "awaiting-decision");
        assert.notEqual(accepted.pipeline?.projectionDigest, displayed.pipeline?.projectionDigest);
        assert.match(accepted.summary.suggestedPrompt, /Diagnostic detail: buildValue/);
        assert.deepEqual((await driver.command({ kind: "capture" })).sends, []);
      }

      const continued = await post("/api/continue", {
        binding: accepted.binding,
        projectionDigest: accepted.pipeline?.projectionDigest,
      });
      assert.equal(continued.status, 200);
      assert.equal((await continued.json() as AutomaticState).stage, "active");
      const captured = await driver.command({ kind: "capture" });
      assert.equal(captured.sends?.length, 1);
      assertExactBytes(captured.sends?.[0]?.prompt ?? "", accepted.summary.suggestedPrompt);

      const duplicate = await post("/api/continue", {
        binding: accepted.binding,
        projectionDigest: accepted.pipeline?.projectionDigest,
      });
      assert.equal(duplicate.status, 422);
      assert.equal((await driver.command({ kind: "capture" })).sends?.length, 1);
      traversed.add(scenario.id);
    } finally {
      await driver.close();
    }
  }

  assert.deepEqual([...traversed].sort(), manifest.scenarios.map(({ id }) => id).sort());
});

test("packaged extension prepares an inline pasted-text reference and withholds an unrecognized one", async (context) => {
  const manifest = await loadManifest();
  const scenario = manifest.scenarios.find(({ id }) => id === "unit-test-noise");
  assert.ok(scenario);
  const tap = scenario.sources.find(({ role }) => role === "test-output");
  assert.ok(tap);
  const content = await readSource(tap);
  const { directory, bundle } = await copyBundle(context, "packaged inline attachment");
  const projectWorkspace = join(directory, "project workspace");
  await mkdir(projectWorkspace, { recursive: true });
  for (const source of initialSources(scenario)) {
    await writeFile(join(projectWorkspace, source.displayName), await readSource(source), "utf8");
  }
  const copilotHome = join(directory, "copilot home");
  const attachmentDirectory = join(copilotHome, "workspaces", "host-session", "attachments");
  const attachmentPath = join(attachmentDirectory, "pasted-text-2d6f8a1c-3b4e-4c5d-9e6f-7a8b9c0d1e2f.txt");
  await mkdir(attachmentDirectory, { recursive: true });
  await writeFile(attachmentPath, content, "utf8");
  const lines = content.split(/\r\n|\n|\r/).length;
  const task = scenario.task.text.trim();
  const driver = await startPackagedExtension(context, bundle, directory, {
    CONTEXT_OVERFLOW_PROJECT_WORKSPACE: projectWorkspace,
    COPILOT_HOME: copilotHome,
  });
  try {
    const drifted = await driver.command({
      kind: "submit",
      prompt: `${task} Attached file: ${lines} lines [${attachmentPath}]`,
    });
    assert.equal(drifted.ok, true, drifted.error);
    const withheld = (drifted.result as { modifiedPrompt?: string } | undefined)?.modifiedPrompt ?? "";
    assert.match(withheld, /^\[CONTEXT OVERFLOW - AUTOMATIC PASTE WITHHELD\]/);
    assert.match(withheld, /not in a recognized format/);
    assert.doesNotMatch(withheld, /not ok 121|fixture setup/);
    assert.deepEqual((await driver.command({ kind: "capture" })).sends, []);

    const opened = await driver.command({
      kind: "prompt",
      prompt: `${task}Attached file: ${lines} lines (${attachmentPath}) Keep the fix small.`,
    });
    assert.equal(opened.ok, true, opened.error);
    assert.equal((opened.result as { suppressOutput?: boolean } | undefined)?.suppressOutput, true);
    assert.equal((opened.result as { modifiedPrompt?: string } | undefined)?.modifiedPrompt, "");
    assert.ok(opened.opened?.result.url);
    const location = new URL(opened.opened.result.url);
    const token = location.hash.slice(1);
    const response = await fetch(`${location.origin}/api/state`, {
      headers: { "x-context-overflow-token": token },
    });
    assert.equal(response.status, 200);
    const displayed = await response.json() as AutomaticState & {
      request: string;
      summary: { originalTokens: number; preparedTokens: number };
    };
    assert.equal(displayed.stage, "awaiting-decision");
    assert.equal(displayed.request, `${task} Keep the fix small.`);
    assert.ok(displayed.summary.preparedTokens < displayed.summary.originalTokens);
    assert.match(displayed.summary.suggestedPrompt, /not ok 121 - total adds positive prices/);
    assert.doesNotMatch(displayed.summary.suggestedPrompt, /pasted-text-|^ok 1 - total fixture setup 1\r?$/m);

    // The approved text quotes an attachment reference in a shape the expander rejects.
    const quoted = `${displayed.summary.suggestedPrompt}\nAttached file: ${lines} lines [${attachmentPath}]`;
    const continued = await fetch(`${location.origin}/api/continue`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-context-overflow-token": token,
        origin: location.origin,
      },
      body: JSON.stringify({ binding: displayed.binding, projectionDigest: displayed.pipeline?.projectionDigest, prompt: quoted }),
    });
    assert.equal(continued.status, 200);
    const sends = (await driver.command({ kind: "capture" })).sends ?? [];
    assert.equal(sends.length, 1);
    assert.equal(sends[0]?.prompt, quoted);

    // The host re-enters this hook with the approved send. Exactly that text is released,
    // even though it quotes a reference that would otherwise be withheld.
    const reentered = await driver.command({ kind: "submit", prompt: quoted });
    assert.equal(reentered.ok, true, reentered.error);
    assert.match((reentered.result as { additionalContext?: string } | undefined)?.additionalContext ?? "", /already reviewed this prompt/);
    assert.equal((reentered.result as { modifiedPrompt?: string } | undefined)?.modifiedPrompt, undefined);
    // Any other prompt during the approved turn is checked again instead of passing through.
    const altered = await driver.command({ kind: "submit", prompt: `${quoted}\nAlso rerun it.` });
    assert.equal(altered.ok, true, altered.error);
    assert.match((altered.result as { modifiedPrompt?: string } | undefined)?.modifiedPrompt ?? "", /^\[CONTEXT OVERFLOW - AUTOMATIC PASTE WITHHELD\]/);
  } finally {
    await driver.close();
  }
});

async function attachmentScenario(context: TestContext, label: string, extraEnvironment: Record<string, string> = {}) {
  const manifest = await loadManifest();
  const scenario = manifest.scenarios.find(({ id }) => id === "unit-test-noise");
  assert.ok(scenario);
  const tap = scenario.sources.find(({ role }) => role === "test-output");
  assert.ok(tap);
  const content = await readSource(tap);
  const { directory, bundle } = await copyBundle(context, label);
  const projectWorkspace = join(directory, "project workspace");
  await mkdir(projectWorkspace, { recursive: true });
  const copilotHome = join(directory, "copilot home");
  const attachmentDirectory = join(copilotHome, "workspaces", "host-session", "attachments");
  await mkdir(attachmentDirectory, { recursive: true });
  const attachment = async (uuid: string, text = content) => {
    const path = join(attachmentDirectory, `pasted-text-${uuid}.txt`);
    await writeFile(path, text, "utf8");
    return path;
  };
  const lines = content.split(/\r\n|\n|\r/).length;
  const driver = await startPackagedExtension(context, bundle, directory, {
    CONTEXT_OVERFLOW_PROJECT_WORKSPACE: projectWorkspace,
    COPILOT_HOME: copilotHome,
    ...extraEnvironment,
  });
  return { driver, attachment, lines, content, task: scenario.task.text.trim() };
}

function toolDecision(response: DriverResponse): { permissionDecision?: string; permissionDecisionReason?: string } | undefined {
  assert.equal(response.ok, true, response.error);
  return response.result as { permissionDecision?: string; permissionDecisionReason?: string } | undefined;
}

test("packaged extension stops the intercepted turn and blocks tools until the panel decides", async (context) => {
  const { driver, attachment, lines, task } = await attachmentScenario(context, "packaged turn stop");
  try {
    const firstPaste = await attachment("6a1f0c2e-7b3d-4e5f-9a8b-1c2d3e4f5a6b");
    const opened = await driver.command({ kind: "prompt", prompt: `${task} Attached file: ${lines} lines (${firstPaste})` });
    assert.equal(opened.ok, true, opened.error);
    assert.equal((opened.result as { modifiedPrompt?: string } | undefined)?.modifiedPrompt, "");
    assert.ok(opened.opened?.result.url);

    // The host still starts a turn for the emptied prompt; exactly that turn is aborted.
    await driver.command({ kind: "event", type: "user.message", data: { interactionId: "intercepted-1" } });
    assert.equal((await driver.command({ kind: "event", type: "assistant.turn_start", data: { interactionId: "intercepted-1" } })).aborts, 1);
    assert.equal((await driver.command({ kind: "event", type: "assistant.turn_start", data: { interactionId: "unrelated" } })).aborts, 1);

    // While the panel waits, no tool runs, and the withheld paste cannot be read.
    const read = toolDecision(await driver.command({ kind: "tool", toolName: "view", toolArgs: { path: firstPaste } }));
    assert.equal(read?.permissionDecision, "deny");
    assert.match(read?.permissionDecisionReason ?? "", /withheld this paste/);
    const search = toolDecision(await driver.command({ kind: "tool", toolName: "glob", toolArgs: { pattern: "**/*" } }));
    assert.equal(search?.permissionDecision, "deny");
    assert.match(search?.permissionDecisionReason ?? "", /waiting for the user's decision/);
    // An agent cannot open the user's review panel itself.
    const agentOpen = await driver.command({ kind: "agent-open" });
    assert.equal(agentOpen.ok, false);
    assert.match(agentOpen.error ?? "", /cannot be opened by an agent/);

    // A typed prompt while the panel waits is intercepted and its turn stopped as well.
    const typed = await driver.command({ kind: "submit", prompt: "What should I do next?" });
    assert.equal((typed.result as { modifiedPrompt?: string } | undefined)?.modifiedPrompt, "");
    await driver.command({ kind: "event", type: "user.message", data: { interactionId: "typed-1" } });
    assert.equal((await driver.command({ kind: "event", type: "assistant.turn_start", data: { interactionId: "typed-1" } })).aborts, 2);
    assert.deepEqual((await driver.command({ kind: "capture" })).sends, []);

    const location = new URL(opened.opened.result.url);
    const token = location.hash.slice(1);
    const readState = async () => await (await fetch(`${location.origin}/api/state`, {
      headers: { "x-context-overflow-token": token },
    })).json() as AutomaticState;
    const state = await readState();
    const continued = await fetch(`${location.origin}/api/continue`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-context-overflow-token": token, origin: location.origin },
      body: JSON.stringify({ binding: state.binding, projectionDigest: state.pipeline?.projectionDigest }),
    });
    assert.equal(continued.status, 200);
    const sends = (await driver.command({ kind: "capture" })).sends ?? [];
    assert.equal(sends.length, 1);

    // An idle event from before the approved prompt arrives does not end the dispatch.
    await driver.command({ kind: "event", type: "session.idle" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal((await readState()).stage, "active");

    // The approved send runs normally: it passes the hook and its turn is not aborted.
    const approvedHook = (await driver.command({ kind: "submit", prompt: sends[0]?.prompt ?? "" })).result as
      { modifiedPrompt?: string; additionalContext?: string } | undefined;
    assert.equal(approvedHook?.modifiedPrompt, undefined);
    assert.match(approvedHook?.additionalContext ?? "", /Do not open Context Overflow canvases/);
    await driver.command({ kind: "event", type: "user.message", data: { interactionId: "approved-1" } });
    assert.equal((await driver.command({ kind: "event", type: "assistant.turn_start", data: { interactionId: "approved-1" } })).aborts, 2);
    assert.equal(toolDecision(await driver.command({ kind: "tool", toolName: "glob", toolArgs: { pattern: "**/*" } })), undefined);
    // The original paste stays out of model context after approval.
    assert.equal(toolDecision(await driver.command({ kind: "tool", toolName: "view", toolArgs: { path: firstPaste } }))?.permissionDecision, "deny");

    // The idle after the approved turn completes the dispatch.
    await driver.command({ kind: "event", type: "session.idle" });
    const deadline = Date.now() + 5_000;
    while ((await readState()).stage !== "completed" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal((await readState()).stage, "completed");

    // A new paste during the approved turn opens a new review instead of passing through.
    const secondPaste = await attachment("7b2e1d3f-8c4a-4f6b-8b9c-2d3e4f5a6b7c");
    const reviewedAgain = await driver.command({ kind: "prompt", prompt: `${task} Attached file: ${lines} lines (${secondPaste})` });
    assert.equal(reviewedAgain.ok, true, reviewedAgain.error);
    assert.equal((reviewedAgain.result as { modifiedPrompt?: string } | undefined)?.modifiedPrompt, "");
    assert.notEqual(reviewedAgain.opened?.instanceId, opened.opened.instanceId);
    assert.equal((await driver.command({ kind: "capture" })).sends?.length, 1);
  } finally {
    await driver.close();
  }
});

test("packaged extension withholds a paste that arrives before the session has joined", async (context) => {
  const { driver, attachment, lines, task } = await attachmentScenario(context, "packaged early paste", {
    CONTEXT_OVERFLOW_TEST_JOIN_DELAY_MS: "3000",
  });
  try {
    const paste = await attachment("8c3f2e4a-9d5b-4a7c-9cad-3e4f5a6b7c8d");
    const early = await driver.command({ kind: "submit", prompt: `${task} Attached file: ${lines} lines (${paste})` });
    assert.equal(early.ok, true, early.error);
    const withheld = (early.result as { modifiedPrompt?: string } | undefined)?.modifiedPrompt ?? "";
    assert.match(withheld, /^\[CONTEXT OVERFLOW - AUTOMATIC PASTE WITHHELD\]/);
    assert.match(withheld, /still starting/);
    assert.equal(toolDecision(await driver.command({ kind: "tool", toolName: "view", toolArgs: { path: paste } }))?.permissionDecision, "deny");
    // An ordinary prompt is not held back while the extension starts.
    assert.equal((await driver.command({ kind: "submit", prompt: "Hello there" })).result, undefined);
  } finally {
    await driver.close();
  }
});

test("packaged extension references pasted copies of + attached files instead of repeating them", async (context) => {
  const manifest = await loadManifest();
  const scenario = manifest.scenarios.find(({ id }) => id === "unit-test-noise");
  assert.ok(scenario);
  const byRole = async (role: string) => {
    const source = scenario.sources.find((candidate) => candidate.role === role);
    assert.ok(source);
    return readSource(source);
  };
  const [tap, implementation, testSource] = await Promise.all([
    byRole("test-output"),
    byRole("implementation-source"),
    byRole("test-source"),
  ]);
  const { directory, bundle } = await copyBundle(context, "packaged in-scope references");
  const projectWorkspace = join(directory, "project workspace");
  await mkdir(projectWorkspace, { recursive: true });
  const workspaceTest = join(projectWorkspace, "total.test.ts");
  await writeFile(workspaceTest, testSource, "utf8");
  const copilotHome = join(directory, "copilot home");
  const attachments = join(copilotHome, "attachments");
  const attachedSource = join(attachments, "3f2b8c1a-9d4e-4f6a-8b7c-1e2d3c4b5a69-total.ts");
  await mkdir(attachments, { recursive: true });
  await writeFile(attachedSource, implementation, "utf8");
  // Desktop turns the large paste into a pasted-text attachment; the hook expands it, and the
  // expanded prompt no longer carries host context such as <tagged_files>.
  const pasteDirectory = join(copilotHome, "workspaces", "host-session", "attachments");
  const pastePath = join(pasteDirectory, "pasted-text-5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a.txt");
  await mkdir(pasteDirectory, { recursive: true });
  await writeFile(pastePath, [tap, "", "total.ts", implementation, "total.test.ts", testSource].join("\n"), "utf8");
  const prompt = [
    `${scenario.task.text.trim()} Attached file: total.ts (${attachedSource}) Attached file: 140 lines (${pastePath})`,
    "",
    "<tagged_files>",
    `* ${workspaceTest} (5 lines)`,
    `* ${pastePath} (140 lines)`,
    "</tagged_files>",
  ].join("\n");
  const driver = await startPackagedExtension(context, bundle, directory, {
    CONTEXT_OVERFLOW_PROJECT_WORKSPACE: projectWorkspace,
    COPILOT_HOME: copilotHome,
  });
  try {
    const opened = await driver.command({ kind: "prompt", prompt });
    assert.equal(opened.ok, true, opened.error);
    assert.ok(opened.opened?.result.url);
    const location = new URL(opened.opened.result.url);
    const token = location.hash.slice(1);
    const response = await fetch(`${location.origin}/api/state`, {
      headers: { "x-context-overflow-token": token },
    });
    assert.equal(response.status, 200);
    const displayed = await response.json() as AutomaticState & {
      summary: { signals: Array<{ id: string; status: string }> };
    };
    assert.equal(displayed.summary.signals.find(({ id }) => id === "CQ-01")?.status, "present");
    assert.match(
      displayed.summary.suggestedPrompt,
      /\[total\.ts lines 1-3: identical to the attached file .+-total\.ts; pasted copy omitted\.\]/,
    );
    assert.ok(displayed.summary.suggestedPrompt.includes(
      "[total.test.ts lines 1-5: identical to the attached workspace file; pasted copy omitted.]",
    ));
    assert.doesNotMatch(displayed.summary.suggestedPrompt, /return prices\.reduce|assert\.equal\(total\(\[4\]\), 4\)/);

    const continued = await fetch(`${location.origin}/api/continue`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-context-overflow-token": token,
        origin: location.origin,
      },
      body: JSON.stringify({ binding: displayed.binding, projectionDigest: displayed.pipeline?.projectionDigest }),
    });
    assert.equal(continued.status, 200);
    const sends = (await driver.command({ kind: "capture" })).sends ?? [];
    assert.equal(sends.length, 1);
    assertExactBytes(sends[0]?.prompt ?? "", displayed.summary.suggestedPrompt);
  } finally {
    await driver.close();
  }
});

test("packaged extension canvas cancellation keeps the decision unsent", async (context) => {
  const manifest = await loadManifest();
  const scenario = manifest.scenarios.find(({ id }) => id === "unit-test-noise");
  assert.ok(scenario);
  const { directory, bundle } = await copyBundle(context, "packaged cancellation flow");
  const driver = await startPackagedExtension(context, bundle, directory);
  try {
    const opened = await driver.command({ kind: "prompt", prompt: await inlinePrompt(scenario) });
    assert.equal(opened.ok, true, opened.error);
    assert.ok(opened.opened?.result.url);
    assert.deepEqual((await driver.command({ kind: "capture" })).sends, []);
    const cancelled = await driver.command({ kind: "cancel" });
    assert.equal(cancelled.ok, true, cancelled.error);
    assert.deepEqual((await driver.command({ kind: "capture" })).sends, []);
    const reopened = await driver.command({ kind: "prompt", prompt: await inlinePrompt(scenario) });
    assert.equal(reopened.ok, true, reopened.error);
    assert.ok(reopened.opened?.result.url);
    assert.notEqual(reopened.opened?.instanceId, opened.opened?.instanceId);
    assert.deepEqual((await driver.command({ kind: "capture" })).sends, []);
  } finally {
    await driver.close();
  }
});

test("packaged runtime reports missing and broken startup separately", async (context) => {
  const { directory, bundle } = await copyBundle(context, "packaged runtime startup");
  const locator = await import(
    pathToFileURL(join(bundle, "com.github.copilot", "extensions", "context-overflow", "runtime-locator.mjs")).href
  ) as RuntimeLocator;
  const extensionDirectory = join(directory, "broken", "com.github.copilot", "extensions", "context-overflow");
  await assert.rejects(
    () => locator.resolveExtensionRuntime(extensionDirectory, async () => ({})),
    /npm run build/,
  );
  await mkdir(join(directory, "broken", "runtime"), { recursive: true });
  await writeFile(
    join(directory, "broken", "runtime", "extension-runtime.mjs"),
    'throw new Error("PACKAGED_RUNTIME_STARTUP_FAILURE");\n',
    "utf8",
  );
  await assert.rejects(
    () => locator.resolveExtensionRuntime(
      extensionDirectory,
      (path) => import(pathToFileURL(path).href),
    ),
    /PACKAGED_RUNTIME_STARTUP_FAILURE/,
  );
});

test("packaged configured-source handoff stays separate and sends one exact approved payload", async (context) => {
  const fixture = await pluginFixture(context);
  const { bundle } = await copyBundle(context, "packaged configured handoff");
  const guard = join(fixture.directory, "bundle-guard.mjs");
  await copyFile(new URL("./fixtures/bundle-guard.mjs", import.meta.url), guard);
  const cliPath = join(fixture.directory, "fake-success.js");
  await copyFile(new URL("./fixtures/fake-copilot.cjs", import.meta.url), cliPath);
  await writeFile(join(fixture.directory, "package.json"), '{"type":"commonjs"}');
  await writeFile(fixture.configPath, JSON.stringify({
    ...fixture.config.value,
    copilot: { cliPath, model: "deterministic-test-model", timeoutMs: 60_000 },
  }));

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", pathToFileURL(guard).href, join(bundle, "runtime", "mcp.mjs")],
    cwd: fixture.directory,
    env: {
      CONTEXT_OVERFLOW_CONFIG: fixture.configPath,
      CONTEXT_OVERFLOW_TEST_BUNDLE: bundle,
    },
    stderr: "pipe",
  });
  const diagnostics: string[] = [];
  transport.stderr?.on("data", (chunk: Buffer) => diagnostics.push(chunk.toString()));
  const client = new Client({ name: "packaged-configured-handoff", version: "1.0.0" });
  let connected = false;
  try {
    await client.connect(transport);
    connected = true;
    const pendingResult = await client.callTool({
      name: "context_prepare",
      arguments: { sourceIds: ["selected"], intent: "diagnose", options: { neighborLines: 0 } },
    });
    const pending = ReceiptSchema.parse(pendingResult.structuredContent);
    const capturePath = join(fixture.directory, "capture.jsonl");
    assert.equal(methodRows(await captureRows(capturePath), "session.send").length, 0);

    const store = await FileSystemStore.open(fixture.config.value.store, { create: false });
    const approved = await recordUserDecision(store, pending.binding.anchorCaseHandle, pending.binding, "approve");
    assert.ok(approved.state.decision);
    assert.equal(methodRows(await captureRows(capturePath), "session.send").length, 0);

    const result = await client.callTool({
      name: "context_handoff",
      arguments: {
        anchor: pending.binding.anchorCaseHandle,
        binding: approved.binding,
        decisionId: approved.state.decision.id,
      },
    });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    const response = result.structuredContent as { response?: { text?: unknown } };
    assert.equal(response.response?.text, "Deterministic stdio fake response; no model invoked.");

    const rows = await captureRows(capturePath);
    const sends = methodRows(rows, "session.send");
    assert.equal(sends.length, 1);
    const prepared = await loadPreparedContext(store, pending.binding.anchorCaseHandle);
    const transmitted = sends[0]?.params?.prompt;
    assert.equal(typeof transmitted, "string");
    if (typeof transmitted !== "string") throw new Error("The packaged provider did not receive a prompt.");
    assertExactBytes(transmitted, prepared.document.context.preparedText);
    assert.equal(methodRows(rows, "session.create").length, 1);
    assert.equal(diagnostics.join(""), "");
  } finally {
    if (connected) await client.close();
  }
});
