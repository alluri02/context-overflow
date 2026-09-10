import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { prepareContext } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import { consumeApprovedReview, createReceiptSummary, inspectReceipt, startReview } from "@context-overflow/review";
import type { ReceiptSummary } from "@context-overflow/review";
import { recordUserDecision } from "@context-overflow/review/interactive";
import { approveInteractively } from "../apps/cli/dist/review.js";
import { assertCliFailure, executable, runCli, temporaryDirectory } from "./cli-helpers.ts";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryReviewStore } from "./review-helpers.ts";

test("full CLI fallback inspects, retrieves exact bytes, restores a new case, rejects and re-prepares without hidden handoff", async (context) => {
  const directory = await temporaryDirectory(context);
  const content = "\ufeffERROR synthetic e\u0301 \u{1f600}\0\r\n".repeat(40);
  const prepared = runCli(["prep", "--json", "--neighbors", "0", "--intent", "diagnose", "--source-id", "source", "-"], directory, Buffer.from(content));
  assert.equal(prepared.status, 0, prepared.stderr);
  const anchor: string = JSON.parse(prepared.stdout).caseHandle;
  const started = runCli(["review", "start", "--case", anchor, "--json"], directory);
  assert.equal(started.status, 0, started.stderr);
  const summary: ReceiptSummary = JSON.parse(started.stdout);
  assert.equal(summary.status, "pending");
  assertCliFailure(["review", "inspect", "--case", anchor, "--limit", "3"], /require an explicit --section/, directory);
  const inspected = runCli(["review", "inspect", "--case", anchor], directory);
  assert.equal(inspected.status, 0, inspected.stderr);
  assert.match(inspected.stdout, /local context receipt/);
  const page = runCli(["review", "inspect", "--case", anchor, "--section", "transformations", "--limit", "1"], directory);
  assert.equal(page.status, 0, page.stderr);
  const omission: string = JSON.parse(page.stdout).items[0].id;
  const text = runCli(["review", "text", "--case", anchor, "--view", "omission", "--omission", omission, "--limit", "20", "--json"], directory);
  assert.equal(text.status, 0, text.stderr);
  assert.ok(JSON.parse(text.stdout).nextOffset > 0);
  const exact = spawnSync(process.execPath, [executable, "review", "retrieve", "--case", anchor, "--handle", summary.sources[0]!.handle], {
    cwd: directory, timeout: 30_000,
  });
  assert.equal(exact.status, 0, exact.stderr.toString());
  assert.deepEqual(exact.stdout, Buffer.from(content));
  const restored = runCli(["review", "restore", "--case", anchor, "--omission", omission, "--revision", String(summary.binding.revision), "--json"], directory);
  assert.equal(restored.status, 0, restored.stderr);
  const restoredSummary: ReceiptSummary = JSON.parse(restored.stdout);
  assert.notEqual(restoredSummary.binding.caseHandle, anchor);
  assert.equal(restoredSummary.counts.restorations, 1);
  assert.equal(restoredSummary.counts.transformations, 0);
  assertCliFailure(["review", "restore", "--case", anchor, "--omission", omission, "--revision", String(summary.binding.revision)], /stale/, directory);
  const rejected = runCli(["review", "reject", "--case", anchor, "--json"], directory);
  assert.equal(rejected.status, 0, rejected.stderr);
  assert.equal(JSON.parse(rejected.stdout).status, "rejected");
  const afterReject = runCli(["review", "inspect", "--case", anchor, "--json"], directory);
  assert.equal(afterReject.status, 0, afterReject.stderr);
  assert.deepEqual(JSON.parse(afterReject.stdout), JSON.parse(rejected.stdout));
  const reprepare = runCli(["review", "reprepare", "--case", anchor, "--json"], directory);
  assert.equal(reprepare.status, 0, reprepare.stderr);
  const again: ReceiptSummary = JSON.parse(reprepare.stdout);
  assert.equal(again.status, "pending");
  assert.equal(again.binding.caseHandle, restoredSummary.binding.caseHandle);
  assert.notEqual(again.binding.generation, restoredSummary.binding.generation);
  const revoked = runCli(["review", "revoke", "--case", anchor], directory);
  assert.equal(revoked.status, 0, revoked.stderr);
  assertCliFailure(["review", "inspect", "--case", anchor], /changed/, directory);
});

test("CLI refuses piped self-approval, --yes, missing/duplicate selectors, excessive pages and traversal", async (context) => {
  const directory = await temporaryDirectory(context);
  const prepared = runCli(["prep", "--json", "--intent", "diagnose", "--source-id", "x", "--text", "ERROR synthetic\n"], directory);
  const anchor: string = JSON.parse(prepared.stdout).caseHandle;
  assertCliFailure(["review", "inspect", "--case", anchor], /No review is active/, directory);
  assert.equal(runCli(["review", "start", "--case", anchor], directory).status, 0);
  assertCliFailure(["review", "approve", "--case", anchor], /interactive terminal/, directory, "APPROVE anything\n");
  assertCliFailure(["review", "approve", "--case", anchor, "--yes"], /Unknown option/, directory);
  assertCliFailure(["review", "inspect", "--case", anchor, "--case", anchor], /only once/, directory);
  assertCliFailure(["review", "inspect", "--case", anchor, "--section", "evidence", "--limit", "101"], /limit/, directory);
  assertCliFailure(["review", "text", "--case", anchor, "--view", "original", "--source", "foreign"], /does not belong/, directory);
  assertCliFailure(["review", "retrieve", "--case", anchor, "--handle", "../outside"], /handle/, directory);
  assertCliFailure(["review", "retrieve", "--case", anchor, "--handle", anchor], /not in the selected review/, directory);
  assertCliFailure(["review", "restore", "--case", anchor], /--omission/, directory);
  assertCliFailure(["review", "restore", "--case", anchor, "--omission", "x", "--revision=-1"], /unsigned decimal/, directory);
  const current = runCli(["review", "inspect", "--case", anchor, "--json"], directory);
  assert.equal(JSON.parse(current.stdout).status, "pending");
  assert.equal(JSON.parse(current.stdout).decision, null);
});

test("interactive granting adapter requires the displayed phrase and rechecks the exact revision after user input", async () => {
  const store = new MemoryReviewStore();
  const prepared = await prepareContext(intakeOf([{ id: "x", content: "ERROR synthetic\n" }], "diagnose"), store);
  const initial = createReceiptSummary(await startReview(store, prepared.caseHandle));
  let displayed = "";
  await assert.rejects(() => approveInteractively(store, prepared.caseHandle, initial, {
    interactive: true, write: (text) => { displayed = text; }, readLine: async () => "yes",
  }), /did not match/);
  assert.ok(displayed.includes(initial.binding.packageDigest));
  assert.equal((await inspectReceipt(store, prepared.caseHandle)).status, "pending");
  await assert.rejects(() => approveInteractively(store, prepared.caseHandle, initial, {
    interactive: true, write: () => {},
    readLine: async () => {
      await startReview(store, prepared.caseHandle);
      return `APPROVE ${initial.binding.payloadDigest.slice(-12)} r${initial.binding.revision}`;
    },
  }), /changed/);
  const fresh = await inspectReceipt(store, prepared.caseHandle);
  const result = await approveInteractively(store, prepared.caseHandle, fresh, {
    interactive: true, write: () => {},
    readLine: async () => `APPROVE ${fresh.binding.payloadDigest.slice(-12)} r${fresh.binding.revision}`,
  });
  assert.equal(result.status, "approved");
  assert.ok(result.decision?.id);
  assert.equal(result.binding.generation, fresh.binding.generation);
});

test("explicit CLI mutations revoke before package reads, so restoring a temporarily missing file cannot revive old approval", async (context) => {
  for (const action of ["restore", "reprepare", "reject", "revoke"]) {
    const directory = await temporaryDirectory(context);
    const store = await FileSystemStore.open(join(directory, ".context-overflow"));
    const prepared = await prepareContext(intakeOf([{ id: "x", content: "ERROR synthetic repeat\n".repeat(80) }], "diagnose"), store);
    const review = await startReview(store, prepared.caseHandle);
    const approved = await recordUserDecision(store, prepared.caseHandle, review.binding, "approve");
    const packagePath = join(store.directory, "packages", `${prepared.caseHandle.slice("blob:sha256:".length)}.json`);
    const original = await readFile(packagePath);
    await rm(packagePath);
    const args = ["review", action, "--case", prepared.caseHandle];
    if (action === "restore") args.push("--omission", prepared.document.context.transformations[0]!.id);
    const result = runCli(args, directory);
    assert.equal(result.status, action === "revoke" ? 0 : 1, result.stderr);
    if (action !== "revoke") assert.equal(result.stdout, "");
    await writeFile(packagePath, original);
    await assert.rejects(() => consumeApprovedReview(store, prepared.caseHandle, approved.binding, approved.state.decision!.id), /changed/);
  }
});
