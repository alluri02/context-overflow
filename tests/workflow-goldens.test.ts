import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("workflow golden corpus matches its declared outcomes", () => {
  const result = spawnSync(process.execPath, ["scripts/workflow-goldens.mjs"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stdout.match(/^PASS \|/gm)?.length, 5, result.stdout);
  assert.doesNotMatch(result.stdout, /^FAIL \|/m);
});