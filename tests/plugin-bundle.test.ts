import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { FileSystemStore } from "@context-overflow/retrieval";
import { recordUserDecision } from "@context-overflow/review/interactive";
import { inspectReceipt } from "@context-overflow/review";
import { loadPreparedContext } from "@context-overflow/reducer";
import { HandoffResultSchema, OpenReviewSchema, PageSchema, ReceiptSchema, RetrievalPageSchema } from "../apps/plugin/dist/contracts.js";
import { pluginFixture, syntheticSource } from "./plugin-helpers.ts";

test("source checkout does not auto-discover the built-plugin extension", async () => {
  await assert.rejects(
    readFile(new URL("../.github/extensions/context-overflow/extension.mjs", import.meta.url), "utf8"),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT",
  );
});

test("portable bundle initializes/calls/restarts over real stdio outside the checkout, with source/dev imports denied", async (context) => {
  const fixture = await pluginFixture(context, true);
  const bundle = join(fixture.directory, "installed plugin with spaces");
  await cp(new URL("../dist/context-overflow", import.meta.url), bundle, { recursive: true });
  const guard = join(fixture.directory, "bundle-guard.mjs");
  await copyFile(new URL("./fixtures/bundle-guard.mjs", import.meta.url), guard);
  const env: Record<string, string> = {
    CONTEXT_OVERFLOW_CONFIG: fixture.configPath,
    CONTEXT_OVERFLOW_TEST_BUNDLE: bundle,
  };
  const errors: string[] = [];
  async function connect() {
    const transport = new StdioClientTransport({
      command: process.execPath, args: ["--import", pathToFileURL(guard).href, join(bundle, "runtime", "mcp.mjs")],
      cwd: fixture.directory, env, stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer) => errors.push(chunk.toString()));
    const client = new Client({ name: "external-artifact-smoke", version: "1.0.0" });
    context.after(() => client.close());
    await client.connect(transport);
    return client;
  }
  const client = await connect();
  assert.equal((await client.listTools()).tools.length, 13);
  const prepared = await client.callTool({
    name: "context_prepare", arguments: { sourceIds: ["selected"], intent: "diagnose", options: { neighborLines: 0 } },
  });
  const receipt = ReceiptSchema.parse(prepared.structuredContent);
  assert.ok(!JSON.stringify(prepared).includes("PRIVATE_SOURCE_SENTINEL"));
  const anchor = receipt.binding.anchorCaseHandle;
  await client.close();
  const store = await FileSystemStore.open(fixture.config.value.store, { create: false });
  // Synthetic test adapter only; no real authorization or live provider call.
  const approved = await recordUserDecision(store, anchor, receipt.binding, "approve");
  const restarted = await connect();
  const resumed = ReceiptSchema.parse((await restarted.callTool({ name: "context_receipt", arguments: { anchor } })).structuredContent);
  assert.equal(resumed.status, "approved");
  assert.deepEqual(resumed.binding, approved.binding);
  const bound = { anchor, binding: resumed.binding };
  const page = RetrievalPageSchema.parse((await restarted.callTool({
    name: "context_retrieve", arguments: { ...bound, request: { view: "original", sourceId: "selected" }, encoding: "base64" },
  })).structuredContent);
  assert.equal(Buffer.from(page.content, "base64").toString(), syntheticSource);
  const omissions = PageSchema.parse((await restarted.callTool({
    name: "context_inspect", arguments: { ...bound, request: { section: "transformations", limit: 1 } },
  })).structuredContent);
  assert.equal(omissions.items.length, 1);
  if (omissions.section !== "transformations") throw new Error("Expected transformation metadata.");
  const omission = RetrievalPageSchema.parse((await restarted.callTool({
    name: "context_retrieve", arguments: {
      ...bound, request: { view: "omission", transformationId: omissions.items[0]?.id }, encoding: "base64",
    },
  })).structuredContent);
  assert.ok(Buffer.from(omission.content, "base64").byteLength > 0);
  assert.deepEqual((await inspectReceipt(store, anchor)).binding, approved.binding);
  const invalid = await restarted.callTool({
    name: "context_handoff", arguments: { ...bound, approved: true, decisionId: approved.state.decision?.id },
  });
  assert.equal(invalid.isError, true);

  const opened = OpenReviewSchema.parse((await restarted.callTool({
    name: "context_open_review", arguments: { anchor },
  })).structuredContent);
  assert.equal(opened.receipt.status, "pending");
  // The human clicks this link, so its text must carry the same score the panel explains.
  assert.equal(
    opened.label,
    `Sufficiency ${opened.receipt.gate.sufficiency.percent}% · ${opened.receipt.gate.sufficiency.verdict}`,
  );
  const html = await (await fetch(opened.url)).text();
  assert.match(html, /<div id="root"><\/div>/);
  const script = /src="([^"]+\.js)"/.exec(html)?.[1];
  assert.ok(script);
  const asset = await fetch(new URL(script, opened.url));
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("content-type") ?? "", /javascript/);
  const refused = await fetch(`${opened.url}/api/receipt`, {
    method: "POST", headers: { "content-type": "application/json", origin: "https://off-origin.invalid" }, body: "{}",
  });
  assert.equal(refused.status, 403);
  await restarted.close();
  assert.ok(!errors.join("").includes("PRIVATE_SOURCE_SENTINEL"));
  assert.ok(!errors.join("").includes("development dependency"));
});

test("bundled CLI fallback, SDK worker import, manifests and licenses work without sibling sources or node_modules", async (context) => {
  const fixture = await pluginFixture(context);
  const bundle = join(fixture.directory, "artifact without sources");
  await cp(new URL("../dist/context-overflow", import.meta.url), bundle, { recursive: true });
  const guard = join(fixture.directory, "bundle-guard.mjs");
  await copyFile(new URL("./fixtures/bundle-guard.mjs", import.meta.url), guard);
  const env = { ...process.env, CONTEXT_OVERFLOW_TEST_BUNDLE: bundle };
  const run = (entry: string, args: string[]) => spawnSync(process.execPath,
    ["--import", pathToFileURL(guard).href, join(bundle, "runtime", entry), ...args], { cwd: fixture.directory, env, encoding: "utf8", timeout: 15_000 });
  const help = run("cli.mjs", ["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /handoff/);
  assert.match(help.stdout, /update <check\|apply\|settings>/);
  const worker = run("copilot-worker.mjs", []);
  assert.equal(worker.status, 0, worker.stderr);
  assert.equal(worker.stdout, "");
  const prep = run("cli.mjs", ["prep", "--store", fixture.config.value.store, "--intent", "diagnose", "--source-id", "selected", join(fixture.workspace, "synthetic.log")]);
  assert.equal(prep.status, 0, prep.stderr);
  assert.match(prep.stdout, /PRIVATE_SOURCE_SENTINEL/);
  const receipt = await fixture.prepare();
  const receiptPath = join(fixture.directory, "pending receipt.json");
  await writeFile(receiptPath, JSON.stringify(receipt));
  const denied = run("cli.mjs", ["handoff", "--config", fixture.configPath, "--anchor", receipt.binding.anchorCaseHandle, "--receipt", receiptPath]);
  assert.equal(denied.status, 1);
  assert.equal(denied.stdout, "");
  assert.match(denied.stderr, /not-approved/);
  const plugin = JSON.parse(await readFile(join(bundle, "plugin.json"), "utf8"));
  assert.equal(plugin.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  assert.equal(plugin.name, "context-overflow");
  assert.equal(plugin.version, "0.3.0");
  assert.equal(plugin.mcpServers, undefined);
  const agency = JSON.parse(await readFile(join(bundle, "agency.json"), "utf8"));
  assert.deepEqual(agency.engines, ["copilot"]);
  const mcp = JSON.parse(await readFile(join(bundle, "mcp.json"), "utf8"));
  assert.equal(mcp.$schema, "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json");
  assert.deepEqual(mcp.mcpServers["context-overflow"].args, ["${PLUGIN_ROOT}/runtime/mcp.mjs"]);
  assert.equal(mcp.mcpServers["context-overflow"].cwd, "${PLUGIN_ROOT}");
  assert.equal(mcp.mcpServers["context-overflow"].tools, undefined);
  assert.deepEqual(
    JSON.parse(await readFile(join(bundle, "com.github.copilot", "extensions", "context-overflow", "copilot-extension.json"), "utf8")),
    { name: "context-overflow", version: 1 },
  );
  assert.match(await readFile(join(bundle, "context-overflow.cmd"), "utf8"), /runtime\\cli\.mjs/);
  assert.match(await readFile(join(bundle, "context-overflow"), "utf8"), /runtime\/cli\.mjs/);
  const updateState = JSON.parse(await readFile(join(bundle, "update-state.json"), "utf8"));
  assert.equal(updateState.version, "0.3.0");
  assert.ok(updateState.files.some((file: { path?: unknown }) => file.path === "runtime/cli.mjs"));
  const extension = await readFile(join(bundle, "com.github.copilot", "extensions", "context-overflow", "extension.mjs"), "utf8");
  assert.match(extension, /context-overflow-review/);
  assert.match(extension, /context-overflow-paste-review/);
  assert.match(extension, /expandCopilotPastedTextPrompt/);
  assert.match(extension, /void joinSession\(/);
  assert.doesNotMatch(extension, /await joinSession\(/);
  assert.doesNotMatch(extension, /\bgateActive\b/);
  // The shipped panel must advertise its evidence sufficiency score to the host chrome.
  assert.match(extension, /sufficiencyStatus/);
  const canvasStatus = join(bundle, "com.github.copilot", "extensions", "context-overflow", "canvas-status.mjs");
  const { sufficiencyStatus } = (await import(pathToFileURL(canvasStatus).href)) as {
    sufficiencyStatus(percent: unknown, detail: unknown, fallback: string): string;
  };
  assert.equal(sufficiencyStatus(43, "insufficient", "Current receipt"), "Sufficiency 43% · insufficient");
  assert.equal(sufficiencyStatus(undefined, "insufficient", "Current receipt"), "Current receipt");
  const locator = join(bundle, "com.github.copilot", "extensions", "context-overflow", "runtime-locator.mjs");
  assert.match(await readFile(locator, "utf8"), /extension-runtime\.mjs/);
  assert.deepEqual(
    ((await import(pathToFileURL(locator).href)) as { runtimeCandidates(directory: string): string[] })
      .runtimeCandidates(join(bundle, "com.github.copilot", "extensions", "context-overflow"))[0],
    join(bundle, "runtime", "extension-runtime.mjs"),
  );
  assert.match(await readFile(join(bundle, "com.github.copilot", "extensions", "context-overflow", "paste-canvas.mjs"), "utf8"),
    /Go ahead with original prompt/);
  await import(pathToFileURL(join(bundle, "runtime", "extension-runtime.mjs")).href);
  assert.ok(!(await readdir(bundle)).includes(".claude-plugin"));
  assert.ok(!(await readdir(bundle)).includes(".mcp.json"));
  assert.ok(!(await readdir(bundle)).includes("node_modules"));
  assert.equal(await readFile(join(bundle, "LICENSE"), "utf8"), await readFile(new URL("../LICENSE", import.meta.url), "utf8"));
  const notices = await readFile(join(bundle, "THIRD_PARTY_NOTICES.txt"), "utf8");
  assert.match(notices, /@github\/copilot-sdk@1\.0\.13/);
  assert.match(notices, /Copyright GitHub, Inc/);
  assert.match(notices, /@modelcontextprotocol\/sdk@1\.30\.0/);
});

test("complete packaged MCP-to-approved-handoff uses the real bundled SDK with a labeled deterministic provider only", async (context) => {
  const fixture = await pluginFixture(context);
  const bundle = join(fixture.directory, "full flow artifact");
  await cp(new URL("../dist/context-overflow", import.meta.url), bundle, { recursive: true });
  const cliPath = join(fixture.directory, "fake-success.js");
  await copyFile(new URL("./fixtures/fake-copilot.cjs", import.meta.url), cliPath);
  await writeFile(join(fixture.directory, "package.json"), '{"type":"commonjs"}');
  await writeFile(fixture.configPath, JSON.stringify({
    ...fixture.config.value, copilot: { cliPath, model: "deterministic-test-model", timeoutMs: 60_000 },
  }));
  const transport = new StdioClientTransport({
    command: process.execPath, args: [join(bundle, "runtime", "mcp.mjs")], cwd: fixture.directory,
    env: { CONTEXT_OVERFLOW_CONFIG: fixture.configPath }, stderr: "pipe",
  });
  const diagnostics: string[] = [];
  transport.stderr?.on("data", (chunk: Buffer) => diagnostics.push(chunk.toString()));
  const client = new Client({ name: "packaged-synthetic-handoff", version: "1.0.0" });
  try {
    await client.connect(transport);
    const pending = ReceiptSchema.parse((await client.callTool({
      name: "context_prepare", arguments: { sourceIds: ["selected"], intent: "diagnose", options: { neighborLines: 0 } },
    })).structuredContent);
    const anchor = pending.binding.anchorCaseHandle;
    const store = await FileSystemStore.open(fixture.config.value.store, { create: false });
    // Test-only synthetic human adapter; never used to authorize a real provider.
    const approved = await recordUserDecision(store, anchor, pending.binding, "approve");
    assert.ok(approved.state.decision);
    const result = await client.callTool({
      name: "context_handoff", arguments: { anchor, binding: approved.binding, decisionId: approved.state.decision.id },
    });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    const response = HandoffResultSchema.parse(result.structuredContent);
    assert.equal(response.response.text, "Deterministic stdio fake response; no model invoked.");
    const capture = (await readFile(join(fixture.directory, "capture.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    const sends = capture.filter((row) => row.method === "session.send");
    assert.equal(sends.length, 1);
    assert.equal(sends[0].params.prompt, (await loadPreparedContext(store, anchor)).document.context.preparedText);
    assert.deepEqual(Object.keys(sends[0].params).sort(), ["prompt", "sessionId"]);
    assert.deepEqual((await inspectReceipt(store, anchor)).binding, approved.binding);
    assert.equal(diagnostics.join(""), "");
  } finally {
    await client.close();
  }
});
