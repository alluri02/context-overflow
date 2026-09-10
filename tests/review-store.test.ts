import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hashText } from "@context-overflow/core";
import { loadPreparedContext, prepareContext } from "@context-overflow/reducer";
import { FileSystemStore, JOURNAL_LIMITS } from "@context-overflow/retrieval";
import { consumeApprovedReview, createReceiptSummary, inspectReceipt, startReview } from "@context-overflow/review";
import { recordUserDecision } from "@context-overflow/review/interactive";
import { root, temporaryDirectory } from "./cli-helpers.ts";
import { intakeOf } from "./evidence-helpers.ts";

const journalHandle = `blob:${hashText("context-overflow:active-local-review:v1")}`;
function journalPath(directory: string): string {
  return join(directory, "journals", `review-${journalHandle.slice("blob:sha256:".length)}`);
}

test("durable review survives read-only process restart, while explicit reopen supersedes approval", async (context) => {
  const directory = join(await temporaryDirectory(context), "store");
  let store = await FileSystemStore.open(directory);
  const preparation = await prepareContext(intakeOf([{ id: "disk", content: "ERROR synthetic repeat\n".repeat(50) }], "diagnose"), store);
  const review = await startReview(store, preparation.caseHandle);
  const approved = await recordUserDecision(store, preparation.caseHandle, review.binding, "approve");
  const files = await readdir(journalPath(directory));
  const bytes = await Promise.all(files.map((file) => readFile(join(journalPath(directory), file))));
  store = await FileSystemStore.open(directory, { create: false });
  assert.equal((await inspectReceipt(store, preparation.caseHandle)).status, "approved");
  const result = await consumeApprovedReview(store, preparation.caseHandle, approved.binding, approved.state.decision!.id);
  assert.equal(result.preparedText, preparation.document.context.preparedText);
  assert.deepEqual(await readdir(journalPath(directory)), files);
  assert.deepEqual(await Promise.all(files.map((file) => readFile(join(journalPath(directory), file)))), bytes);
  const reopened = await startReview(store, preparation.caseHandle);
  assert.notEqual(reopened.binding.generation, approved.binding.generation);
  await assert.rejects(() => consumeApprovedReview(store, preparation.caseHandle, approved.binding, approved.state.decision!.id), /changed/);
});

test("old saved cases without journals load unchanged and acquire an epoch only when explicitly prepared again", async (context) => {
  const directory = join(await temporaryDirectory(context), "legacy-store");
  const initialStore = await FileSystemStore.open(directory);
  const initial = await prepareContext(intakeOf([{ id: "legacy", content: "ERROR synthetic legacy\n" }], "diagnose"), initialStore);
  const rootBytes = await initialStore.getBlob(initial.caseHandle);
  const packageBytes = await initialStore.getPackage(initial.caseHandle);
  await rm(join(directory, "journals"), { recursive: true });
  const legacyStore = await FileSystemStore.open(directory, { create: false });
  assert.deepEqual((await loadPreparedContext(legacyStore, initial.caseHandle)).document, initial.document);
  assert.equal(await legacyStore.readJournal("preparation", initial.caseHandle), null);
  const review = await startReview(legacyStore, initial.caseHandle);
  assert.deepEqual(review.binding.casePreparation, { revision: 0, digest: null });
  const approved = await recordUserDecision(legacyStore, initial.caseHandle, review.binding, "approve");
  await prepareContext(initial.root.intake, legacyStore, initial.root.options);
  await assert.rejects(() => consumeApprovedReview(legacyStore, initial.caseHandle, approved.binding, approved.state.decision!.id), /changed/);
  assert.deepEqual(await legacyStore.getBlob(initial.caseHandle), rootBytes);
  assert.deepEqual(await legacyStore.getPackage(initial.caseHandle), packageBytes);
});

test("two real processes race for one journal slot; exactly one durable CAS write wins", { timeout: 30_000 }, async (context) => {
  const directory = join(await temporaryDirectory(context), "concurrent");
  const store = await FileSystemStore.open(directory);
  const program = `
    import {FileSystemStore} from "@context-overflow/retrieval";
    const store = await FileSystemStore.open(process.env.REVIEW_TEST_STORE, {create:false});
    process.send("ready");
    process.once("message", async () => {
      try {
        await store.appendJournal("review", process.env.REVIEW_TEST_HANDLE, {revision:0,digest:null}, Buffer.from(process.env.REVIEW_TEST_WRITER));
        process.stdout.write("won");
      } catch (error) {
        if (error.code !== "write-conflict") throw error;
        process.stdout.write("conflict");
      }
      process.disconnect();
    });`;
  const children = ["left", "right"].map((writer) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
      cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: { ...process.env, REVIEW_TEST_STORE: directory, REVIEW_TEST_HANDLE: journalHandle, REVIEW_TEST_WRITER: writer },
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const ready = new Promise<void>((resolve, reject) => {
      const earlyExit = (): void => reject(new Error(stderr || "Journal writer exited before becoming ready."));
      child.once("exit", earlyExit);
      child.once("message", () => { child.removeListener("exit", earlyExit); resolve(); });
      child.once("error", reject);
    });
    const done = new Promise<string>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr || `Child exit ${code}`)));
    });
    context.after(() => { if (child.exitCode === null) child.kill(); });
    return { child, ready, done };
  });
  await Promise.all(children.map((child) => child.ready));
  for (const child of children) child.child.send("start");
  const outputs = await Promise.all(children.map((child) => child.done));
  assert.deepEqual(outputs.sort(), ["conflict", "won"]);
  const head = await store.readJournal("review", journalHandle);
  assert.equal(head?.revision, 1);
  assert.ok(["left", "right"].includes(Buffer.from(head!.bytes).toString()));
  assert.deepEqual(await readdir(journalPath(directory)), ["000001.json"]);
});

test("partial or noncanonical journal heads and revision gaps fail closed without an older approval fallback", async (context) => {
  const directory = join(await temporaryDirectory(context), "store");
  const store = await FileSystemStore.open(directory);
  const prepared = await prepareContext(intakeOf([{ id: "x", content: "ERROR synthetic\n" }], "diagnose"), store);
  const review = await startReview(store, prepared.caseHandle);
  const approved = await recordUserDecision(store, prepared.caseHandle, review.binding, "approve");
  const path = join(journalPath(directory), `${String(approved.binding.revision).padStart(6, "0")}.json`);
  const original = await readFile(path);
  for (const corrupt of ['{"schemaVersion":', `${original.toString()}\n`, original.toString().replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1')]) {
    await writeFile(path, corrupt);
    const before = await readdir(journalPath(directory));
    await assert.rejects(() => inspectReceipt(store, prepared.caseHandle), /journal/);
    assert.deepEqual(await readdir(journalPath(directory)), before);
  }
  await writeFile(path, original);
  await rm(join(journalPath(directory), "000002.json"));
  await assert.rejects(() => inspectReceipt(store, prepared.caseHandle), /revision is missing/);
});

test("journal directories retain the existing symlink/junction protections and record bounds", async (context) => {
  const parent = await temporaryDirectory(context);
  const directory = join(parent, "store");
  const store = await FileSystemStore.open(directory);
  const data = Buffer.from("synthetic");
  await store.appendJournal("review", journalHandle, { revision: 0, digest: null }, data);
  const head = await store.readJournal("review", journalHandle);
  assert.ok(head);
  await assert.rejects(() => store.appendJournal("review", journalHandle, head, new Uint8Array(JOURNAL_LIMITS.maxRecordBytes + 1)), /write limit/);
  await assert.rejects(() => store.readJournal("review", "..\\outside"), /not paths/);
  const moved = join(parent, "original-review-journal");
  await rename(journalPath(directory), moved);
  await symlink(moved, journalPath(directory), "junction");
  await assert.rejects(() => store.readJournal("review", journalHandle), /ordinary directories/);
  const reopened = await FileSystemStore.open(directory, { create: false });
  await assert.rejects(() => reopened.readJournal("review", journalHandle), /ordinary directories/);
  assert.equal(await readFile(join(moved, "000001.json"), "utf8"), "synthetic");
});

test("unexpected journal entry and forged expected revision cannot reset or select another stored review", async (context) => {
  const directory = join(await temporaryDirectory(context), "store");
  const store = await FileSystemStore.open(directory);
  const prepared = await prepareContext(intakeOf([{ id: "x", content: "ERROR synthetic\n" }], "diagnose"), store);
  const review = await startReview(store, prepared.caseHandle);
  const summary = createReceiptSummary(review);
  await assert.rejects(() => recordUserDecision(store, prepared.caseHandle, { ...summary.binding, anchorCaseHandle: journalHandle }, "approve"), /changed/);
  await mkdir(join(journalPath(directory), "unexpected"));
  await assert.rejects(() => inspectReceipt(store, prepared.caseHandle), /unexpected or unsafe/);
});
