import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { prepareContext, loadPreparedContext } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import { ATTACK_VECTORS, formatAttackReport, runAttacks } from "../apps/cli/dist/attack.js";
import { intakeOf } from "./evidence-helpers.ts";

const SOURCE = [
  "TAP version 13",
  ...Array.from({ length: 60 }, (_, index) => `ok ${index + 1} - routine case ${index + 1}`),
  "not ok 61 - settlement: parses the rate table",
  "",
].join("\n");

async function workspace(context: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "context-attack-test-"));
  context.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function prepared(root: string) {
  const store = await FileSystemStore.open(join(root, "store"), { create: true });
  const result = await prepareContext(intakeOf([{ id: "tests", content: SOURCE }], "diagnose"), store);
  return { directory: store.directory, caseHandle: result.caseHandle };
}

test("every attack vector is refused and none is silently accepted", async (context) => {
  const root = await workspace(context);
  const { directory, caseHandle } = await prepared(root);
  const report = await runAttacks(directory, caseHandle, { workspace: join(root, "attacks") });
  assert.equal(report.kind, "evidence-contract-attack");
  assert.equal(report.results.length, ATTACK_VECTORS.length);
  assert.equal(report.accepted, 0);
  assert.equal(report.failClosed, true);
  assert.equal(report.notApplicable, 0, "this fixture must exercise every vector");
  for (const result of report.results) {
    assert.equal(result.outcome, "refused", `${result.vector}: ${result.message ?? ""}`);
    assert.ok(result.code !== null && result.code.length > 0, result.vector);
    assert.ok(result.message !== null && result.message.length > 0, result.vector);
  }
  const rendered = formatAttackReport(report);
  assert.match(rendered, /Fail-closed: \d+ refused/);
  assert.ok(!rendered.includes("ACCEPTED"));
});

test("attacking never modifies the case it is pointed at", async (context) => {
  const root = await workspace(context);
  const { directory, caseHandle } = await prepared(root);
  const before = await loadPreparedContext(await FileSystemStore.open(directory, { create: false }), caseHandle);
  await runAttacks(directory, caseHandle, { workspace: join(root, "attacks") });
  const after = await loadPreparedContext(await FileSystemStore.open(directory, { create: false }), caseHandle);
  assert.deepEqual(after.document, before.document);
  assert.deepEqual(after.root, before.root);
});

test("a selected subset of vectors runs on its own", async (context) => {
  const root = await workspace(context);
  const { directory, caseHandle } = await prepared(root);
  const report = await runAttacks(directory, caseHandle, {
    workspace: join(root, "attacks"), vectors: ["elide-protected-span", "tamper-case-root"],
  });
  assert.deepEqual(report.results.map((result) => result.vector), ["elide-protected-span", "tamper-case-root"]);
  assert.equal(report.refused, 2);
});

test("a case with no omissions reports the omission vector as not applicable rather than passing", async (context) => {
  const root = await workspace(context);
  const store = await FileSystemStore.open(join(root, "unreduced"), { create: true });
  const result = await prepareContext(intakeOf([{ id: "mixed", content: "ERROR boom\n   at Thing.Run() in /src/a.cs:line 3\nINFO ok\n" }], "diagnose"), store);
  const report = await runAttacks(store.directory, result.caseHandle, {
    workspace: join(root, "attacks"), vectors: ["tamper-omission-blob"],
  });
  assert.equal(report.results[0]?.outcome, "not-applicable");
  assert.equal(report.accepted, 0);
  assert.equal(report.failClosed, true);
});
