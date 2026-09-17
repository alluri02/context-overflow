import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { temporaryDirectory } from "./cli-helpers.ts";

const script = fileURLToPath(new URL("../scripts/pipeline-demo.mjs", import.meta.url));
const fixtureRoot = fileURLToPath(new URL("../fixtures/pipeline-pivot/", import.meta.url));

function runDemo(args: string[], cwd: string) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(result.signal, null);
  return result;
}

test("pipeline demo lists cases and shows exact fixture paste from a path with spaces", async (context) => {
  const directory = await temporaryDirectory(context);
  const cwd = join(directory, "demo workspace with spaces");
  await mkdir(cwd);
  const listed = runDemo(["list"], cwd);
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(listed.stdout.trim().split(/\r?\n/), [
    "unit-test-noise",
    "ci-noise-gap",
    "runtime-gap-conflict",
  ]);

  const shown = runDemo(["show", "unit-test-noise"], cwd);
  assert.equal(shown.status, 0, shown.stderr);
  const task = await readFile(join(fixtureRoot, "unit-test-noise", "request.txt"), "utf8");
  const tap = await readFile(join(fixtureRoot, "unit-test-noise", "test-output.tap"), "utf8");
  assert.match(shown.stdout, /case: unit-test-noise/);
  assert.match(shown.stdout, /exact synthetic paste:/);
  assert.ok(shown.stdout.includes(task));
  assert.ok(shown.stdout.includes(tap));
  assert.match(shown.stdout, /named files to add:\r?\n- total\.ts\r?\n- total\.test\.ts/);

  const paste = runDemo(["paste", "unit-test-noise"], cwd);
  assert.equal(paste.status, 0, paste.stderr);
  assert.ok(paste.stdout.startsWith(task));
  assert.ok(paste.stdout.includes(tap));
  assert.doesNotMatch(paste.stdout, /^case:|exact synthetic paste:|named files to add:/m);
});

test("pipeline demo rejects unknown cases and unsupported commands explicitly", async (context) => {
  const directory = await temporaryDirectory(context);
  const cwd = join(directory, "demo workspace with spaces");
  await mkdir(cwd);
  const unknown = runDemo(["show", "does-not-exist"], cwd);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown pipeline case: does-not-exist/);
  assert.doesNotMatch(unknown.stderr, / at file:\/\//);

  const unsupported = runDemo(["install"], cwd);
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stderr, /Usage:/);
});
