import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, readFile, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import type { TestContext } from "node:test";
import { z } from "zod";
import { hashText, PREPARATION_LIMITS } from "@context-overflow/core";
import { CopilotAdapter } from "../apps/plugin/dist/copilot.js";
import { publicError } from "../apps/plugin/dist/errors.js";
import { runtimeEnvironment } from "../apps/plugin/dist/worker-contracts.js";
import { temporaryDirectory } from "./cli-helpers.ts";

const CaptureSchema = z.array(z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("process"), pid: z.number(), argv: z.array(z.string()), cwd: z.string(),
    environmentKeys: z.array(z.string()), home: z.string(), cache: z.string(),
  }),
  z.object({ kind: z.literal("request"), method: z.string(), params: z.record(z.string(), z.unknown()).optional() }),
]));

async function fakeRuntime(context: TestContext, mode: string, timeoutMs = 60_000) {
  const directory = await temporaryDirectory(context);
  const cliPath = join(directory, `fake-${mode}.js`);
  await copyFile(new URL("./fixtures/fake-copilot.cjs", import.meta.url), cliPath);
  await writeFile(join(directory, "package.json"), '{"type":"commonjs"}');
  await writeFile(join(directory, "AGENTS.md"), "PRIVATE_INHERITED_INSTRUCTIONS_MUST_NOT_BE_READ");
  await writeFile(join(directory, "raw-case.log"), "PRIVATE_CASE_FILE_MUST_NOT_BE_READ");
  const adapter = new CopilotAdapter({ cliPath, model: "deterministic-test-model", timeoutMs });
  async function captured() {
    const raw = await readFile(join(directory, "capture.jsonl"), "utf8").catch((cause: NodeJS.ErrnoException) => {
      if (cause.code !== "ENOENT") throw cause;
      throw new Error(`The ${mode} fake runtime recorded nothing, so it never started inside its ${timeoutMs}ms budget and the rejection under test was never reached.`, { cause });
    });
    return CaptureSchema.parse(raw.trim().split("\n").map((line) => JSON.parse(line)));
  }
  return { adapter, captured, directory };
}

test("actual SDK stdio adapter proves empty model/tool configuration before requesting exact prompt, with no inherited history or command-line payload", async (context) => {
  const fake = await fakeRuntime(context, "success");
  const prompt = "Approved synthetic payload \0 \u{1f600}\r\n; $(echo MUST_NOT_EXECUTE)\n";
  let requested = 0;
  const response = await fake.adapter.run(async () => {
    requested++;
    const before = await fake.captured();
    assert.equal(before.some((row) => row.kind === "request" && row.method === "session.send"), false);
    assert.ok(before.some((row) => row.kind === "request" && row.method === "session.tools.getCurrentMetadata"));
    return prompt;
  }, new AbortController().signal);
  assert.equal(requested, 1);
  assert.equal(response, "Deterministic stdio fake response; no model invoked.");
  const capture = await fake.captured();
  const processRow = capture.find((row) => row.kind === "process");
  assert.ok(processRow?.kind === "process");
  assert.ok(!processRow.argv.some((argument) => argument.includes(prompt)));
  assert.ok(processRow.argv.includes("--no-auto-update") && processRow.argv.includes("--stdio"));
  assert.notEqual(processRow.cwd, fake.directory);
  assert.notEqual(processRow.home, processRow.cache);
  assert.ok(!processRow.environmentKeys.includes("CONTEXT_OVERFLOW_CONFIG") && !processRow.environmentKeys.includes("NODE_OPTIONS"));
  await assert.rejects(() => access(processRow.cwd), { code: "ENOENT" });
  const requests = capture.filter((row) => row.kind === "request");
  assert.equal(requests.filter((row) => row.method === "session.create").length, 1);
  assert.equal(requests.some((row) => /resume|join|fork/i.test(row.method)), false);
  const create = requests.find((row) => row.method === "session.create")?.params;
  assert.ok(create);
  assert.equal(create.model, "deterministic-test-model");
  assert.deepEqual(create.availableTools, []);
  assert.deepEqual(create.excludedTools, ["builtin:*", "mcp:*", "custom:*"]);
  assert.deepEqual(create.tools, []);
  assert.deepEqual(create.pluginDirectories, []);
  assert.deepEqual(create.skillDirectories, []);
  assert.deepEqual(create.mcpServers, {});
  for (const key of ["enableConfigDiscovery", "enableFileHooks", "enableHostGitOperations", "enableSessionStore", "enableSkills", "enableSessionTelemetry"]) {
    assert.equal(create[key], false, key);
  }
  assert.equal(create.requestPermission, true);
  assert.equal(create.skipEmbeddingRetrieval, true);
  const send = requests.find((row) => row.method === "session.send")?.params;
  assert.ok(send);
  assert.equal(send.prompt, prompt);
  assert.deepEqual(Object.keys(send).sort(), ["prompt", "sessionId"]);
  assert.equal(requests.filter((row) => row.method === "session.send").length, 1);
});

test("actual SDK isolation/auth/protocol failures send no payload and produce no fallback response", async (context) => {
  for (const mode of ["incompatible", "unauthenticated", "wrong-auth", "patch-failed", "hooks", "unknown-hooks", "wrong-model", "tools", "unknown-tools"]) {
    await context.test(mode, async (child) => {
      const fake = await fakeRuntime(child, mode);
      let requested = false;
      await assert.rejects(() => fake.adapter.run(async () => { requested = true; return "MUST_NOT_SEND"; }, new AbortController().signal));
      assert.equal(requested, false);
      assert.equal((await fake.captured()).some((row) => row.kind === "request" && row.method === "session.send"), false);
    });
  }
});

test("actual SDK rejects provider errors, oversized/incomplete outputs, tool attempts and model changes without exposing raw diagnostics", async (context) => {
  for (const mode of ["provider-error", "oversized", "tool-attempt", "model-switch", "empty", "malformed"]) {
    await context.test(mode, async (child) => {
      const fake = await fakeRuntime(child, mode);
      await assert.rejects(() => fake.adapter.run(async () => "Approved synthetic payload", new AbortController().signal), (error: unknown) => {
        const encoded = JSON.stringify(publicError(error));
        assert.ok(!encoded.includes("PRIVATE_PROVIDER"));
        assert.match(encoded, /provider-/);
        return true;
      });
      assert.equal((await fake.captured()).filter((row) => row.kind === "request" && row.method === "session.send").length, 1);
    });
  }
});

test("deadline and explicit cancellation cover startup and send; stopped workers remove their own temporary state", async (context) => {
  const hanging = await fakeRuntime(context, "hang-start", 1_000);
  const start = Date.now();
  await assert.rejects(() => hanging.adapter.run(async () => "MUST_NOT_SEND", new AbortController().signal), { name: "TimeoutError" });
  assert.ok(Date.now() - start < 7_000);
  const cancelled = await fakeRuntime(context, "success");
  const controller = new AbortController();
  await assert.rejects(() => cancelled.adapter.run(async () => {
    controller.abort(new DOMException("Synthetic cancellation at the final send boundary.", "AbortError"));
    return "MUST_NOT_SEND";
  }, controller.signal), { name: "AbortError" });
  const capture = await cancelled.captured();
  assert.equal(capture.some((row) => row.kind === "request" && row.method === "session.send"), false);
  for (const row of capture) {
    if (row.kind === "process") await assert.rejects(() => access(row.home), { code: "ENOENT" });
  }
});

test("inner environment keeps supported auth locations but drops tokens, injection, prior homes and Agency/provider overrides", () => {
  const env = runtimeEnvironment("C:\\synthetic\\private-call", {
    PATH: "synthetic-path", HOME: "synthetic-home", GH_CONFIG_DIR: "synthetic-gh-config",
    GH_TOKEN: "SECRET", GITHUB_TOKEN: "SECRET", NODE_OPTIONS: "--require hostile.js",
    CONTEXT_OVERFLOW_CONFIG: "private-config", COPILOT_HOME: "old-history",
    COPILOT_CACHE_HOME: "old-cache", COPILOT_CLI_PATH: "unapproved.exe",
    AGENCY_MODEL: "wrong", OPENAI_API_KEY: "SECRET", OPENAI_BASE_URL: "https://wrong.invalid",
  });
  assert.equal(env.PATH, "synthetic-path");
  assert.equal(env.GH_CONFIG_DIR, "synthetic-gh-config");
  assert.ok(!JSON.stringify(env).includes("SECRET"));
  assert.ok(!JSON.stringify(env).includes("old-history") && !JSON.stringify(env).includes("old-cache"));
  assert.equal(env.COPILOT_DISABLE_KEYTAR, "1");
  assert.equal(env.COPILOT_AUTO_UPDATE, "false");
});

test("the inclusive 8 MiB approved-payload boundary travels over IPC/stdin, never command-line arguments", async (context) => {
  const fake = await fakeRuntime(context, "success", 30_000);
  const framing = "Synthetic approved boundary \0 \u{1f600}\r\n";
  const prompt = framing + "x".repeat(PREPARATION_LIMITS.maxPreparedBytes - Buffer.byteLength(framing));
  const response = await fake.adapter.run(async () => prompt, new AbortController().signal);
  assert.match(response, /Deterministic stdio fake/);
  const capture = await fake.captured();
  const send = capture.find((row) => row.kind === "request" && row.method === "session.send");
  assert.ok(send?.kind === "request");
  const transmitted = send.params?.prompt;
  assert.equal(typeof transmitted, "string");
  if (typeof transmitted !== "string") throw new Error("Expected exact synthetic prompt.");
  assert.equal(Buffer.byteLength(transmitted), PREPARATION_LIMITS.maxPreparedBytes);
  assert.equal(hashText(transmitted), hashText(prompt));
  const processRow = capture.find((row) => row.kind === "process");
  assert.ok(processRow?.kind === "process");
  assert.ok(processRow.argv.join(" ").length < 1000);
  const tooLarge = await fakeRuntime(context, "success", 30_000);
  await assert.rejects(() => tooLarge.adapter.run(async () => `${prompt}x`, new AbortController().signal), /unexpected event|incomplete response/);
  assert.equal((await tooLarge.captured()).some((row) => row.kind === "request" && row.method === "session.send"), false);
});

test("worker blocks already-processed adjacent IPC cancellation before initiating SDK send", () => {
  const result = spawnSync(process.execPath, [
    "--experimental-vm-modules", fileURLToPath(new URL("./fixtures/adjacent-cancel.mjs", import.meta.url)),
  ], { encoding: "utf8", timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /blocked all SDK sends/);
});
