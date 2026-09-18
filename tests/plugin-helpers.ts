import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { PluginConfigSchema, resolveConfig } from "../apps/plugin/dist/config.js";
import { ReceiptSchema } from "../apps/plugin/dist/contracts.js";
import { createToolRuntime } from "../apps/plugin/dist/tools.js";
import type { FreshContextAdapter } from "../apps/plugin/dist/handoff.js";
import { temporaryDirectory } from "./cli-helpers.ts";

export const syntheticSource = [
  "CI run 42, job build, step compile",
  "Run: npm run build",
  "AssertionError: synthetic result differs",
  "Expected: 1",
  "Received: 0",
  ...Array.from({ length: 80 }, () => "ERROR synthetic PRIVATE_SOURCE_SENTINEL"),
  "Process completed with exit code 1.",
].join("\n") + "\n";

export async function pluginFixture(context: TestContext, allowContentTools = false, adapter?: FreshContextAdapter) {
  const directory = await temporaryDirectory(context);
  const workspace = join(directory, "selected workspace with spaces");
  await mkdir(workspace);
  await writeFile(join(workspace, "synthetic.log"), syntheticSource);
  const value = PluginConfigSchema.parse({
    schemaVersion: 1, workspace, store: join(directory, "cases"),
    sources: [{ id: "selected", path: "synthetic.log" }], allowContentTools,
  });
  const config = await resolveConfig(value);
  const errors: string[] = [];
  const runtime = createToolRuntime(config, { ...(adapter === undefined ? {} : { adapter }), onError: (code) => errors.push(code) });
  context.after(() => runtime.close());
  const configPath = join(directory, "plugin configuration.json");
  await writeFile(configPath, JSON.stringify(value));
  async function prepare() {
    return ReceiptSchema.parse(await runtime.call("context_prepare", {
      sourceIds: ["selected"],
      request: "Identify the CI build failure.",
      intent: "diagnose",
      options: { neighborLines: 0 },
    }, new AbortController().signal));
  }
  return { directory, workspace, config, configPath, errors, runtime, prepare };
}
