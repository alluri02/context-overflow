import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("..", import.meta.url));
export const executable = fileURLToPath(new URL("../apps/cli/bin/context-overflow.js", import.meta.url));

export function runCli(args: string[], cwd = root, input?: string | Uint8Array, timeout = 15_000) {
  const result = spawnSync(process.execPath, [executable, ...args], {
    cwd,
    encoding: "utf8",
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.signal, null, "CLI must finish without a terminating signal.");
  return result;
}

export async function temporaryDirectory(context: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "context-overflow-input-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

export function assertCliFailure(args: string[], pattern: RegExp, cwd = root, input?: string | Uint8Array, timeout?: number): void {
  const result = runCli(args, cwd, input, timeout);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "", "A failure must not emit a success-shaped or partial result.");
  assert.match(result.stderr, pattern);
}
