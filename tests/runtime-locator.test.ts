import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { temporaryDirectory } from "./cli-helpers.ts";

interface Locator {
  runtimeCandidates(extensionDirectory: string): string[];
  resolveExtensionRuntime(extensionDirectory: string, importModule: (path: string) => Promise<unknown>): Promise<unknown>;
  createRuntimeLoader(
    extensionDirectory: string,
    importModule: (path: string) => Promise<unknown>,
  ): () => Promise<unknown>;
}

const locator = await import(
  new URL("../apps/plugin/copilot-extension/context-overflow/runtime-locator.mjs", import.meta.url).href
) as unknown as Locator;

test("the extension runtime resolves from the packaged and checkout layouts", async (context) => {
  const directory = await temporaryDirectory(context);
  const packaged = join(directory, "plugin", "com.github.copilot", "extensions", "context-overflow");
  const checkout = join(directory, "repo", "apps", "plugin", "copilot-extension", "context-overflow");
  assert.deepEqual(locator.runtimeCandidates(packaged), [
    join(directory, "plugin", "runtime", "extension-runtime.mjs"),
    join(directory, "dist", "context-overflow", "runtime", "extension-runtime.mjs"),
  ]);
  assert.deepEqual(locator.runtimeCandidates(checkout), [
    join(directory, "repo", "apps", "runtime", "extension-runtime.mjs"),
    join(directory, "repo", "dist", "context-overflow", "runtime", "extension-runtime.mjs"),
  ]);

  const bundled = join(directory, "repo", "dist", "context-overflow", "runtime");
  await mkdir(bundled, { recursive: true });
  await writeFile(join(bundled, "extension-runtime.mjs"), "export const ok = true;\n", "utf8");
  const loaded: string[] = [];
  const resolved = await locator.resolveExtensionRuntime(checkout, async (path) => {
    loaded.push(path);
    return { ok: true };
  });
  assert.deepEqual(resolved, { ok: true });
  assert.deepEqual(loaded, [join(bundled, "extension-runtime.mjs")]);
});

test("a missing build reports the build command and a broken runtime reports its own load failure", async (context) => {
  const directory = await temporaryDirectory(context);
  const extension = join(directory, "plugin", "com.github.copilot", "extensions", "context-overflow");
  await assert.rejects(
    () => locator.resolveExtensionRuntime(extension, async () => ({})),
    /npm run build/,
  );
  const runtimeDirectory = join(directory, "plugin", "runtime");
  await mkdir(runtimeDirectory, { recursive: true });
  await writeFile(join(runtimeDirectory, "extension-runtime.mjs"), "export const ok = true;\n", "utf8");
  await assert.rejects(
    () => locator.resolveExtensionRuntime(extension, () => Promise.reject(new Error("PRIVATE_LOAD_FAILURE"))),
    /PRIVATE_LOAD_FAILURE/,
  );
});

test("a failed runtime load is never cached, so a rebuild recovers without restarting the session", async (context) => {
  const directory = await temporaryDirectory(context);
  const extension = join(directory, "plugin", "com.github.copilot", "extensions", "context-overflow");
  let imports = 0;
  const load = locator.createRuntimeLoader(extension, async () => {
    imports++;
    return { built: true };
  });
  await assert.rejects(() => load(), /Build the Context Overflow plugin/);
  await assert.rejects(() => load(), /Build the Context Overflow plugin/);
  assert.equal(imports, 0);

  const runtimeDirectory = join(directory, "plugin", "runtime");
  await mkdir(runtimeDirectory, { recursive: true });
  await writeFile(join(runtimeDirectory, "extension-runtime.mjs"), "export const built = true;\n", "utf8");
  assert.deepEqual(await load(), { built: true });
  assert.deepEqual(await load(), { built: true });
  assert.equal(imports, 1);
});
