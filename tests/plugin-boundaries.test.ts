import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hashText } from "@context-overflow/core";
import { ingest, LocalFileScope, ScopeError } from "@context-overflow/intake";
import { FileSystemStore } from "@context-overflow/retrieval";
import { loadPreparedContext, prepareContext } from "@context-overflow/reducer";
import { inspectReceipt, reprepareReview, startReview } from "@context-overflow/review";
import { recordUserDecision } from "@context-overflow/review/interactive";
import { approvedHandoff } from "../apps/plugin/dist/handoff.js";
import type { FreshContextAdapter } from "../apps/plugin/dist/handoff.js";
import { FactsSchema, FreshnessSchema, PageSchema, ReceiptSchema, RetrievalPageSchema, SourceStatusSchema } from "../apps/plugin/dist/contracts.js";
import { createToolRuntime } from "../apps/plugin/dist/tools.js";
import { publicError } from "../apps/plugin/dist/errors.js";
import { MemoryReviewStore } from "./review-helpers.ts";
import { intakeOf } from "./evidence-helpers.ts";
import { pluginFixture, syntheticSource } from "./plugin-helpers.ts";

const signal = () => new AbortController().signal;

function primaryFailurePointStatus(receipt: ReturnType<typeof ReceiptSchema.parse>): string | undefined {
  return receipt.schemaVersion === 2
    ? receipt.evidenceCoverage.parameters.find(({ id }) =>
        id === "primary_failure_point_resolution")?.status
    : undefined;
}

test("machine preparation only accepts configured source IDs; default receipts never include source/request/payload or paths", async (context) => {
  const fixture = await pluginFixture(context);
  const list = fixture.runtime.list();
  assert.equal(list.length, 13);
  assert.equal(list.some((tool) => /approve|decision/.test(tool.name)), false);
  for (const name of ["context_sources", "context_receipt", "context_facts", "context_freshness", "context_inspect", "context_retrieve"]) {
    assert.equal(list.find((tool) => tool.name === name)?.annotations?.readOnlyHint, true);
  }
  const sources = SourceStatusSchema.parse(await fixture.runtime.call("context_sources", {}, signal()));
  assert.deepEqual(sources.sourceIds, ["selected"]);
  assert.equal(sources.contentToolsEnabled, false);
  for (const input of [
    { sourceIds: ["foreign"] }, { sourceIds: ["selected"], path: "outside" },
    { sourceIds: ["selected", "selected"] }, { sourceIds: ["selected"], approved: true },
    { sourceIds: ["selected"], request: "x".repeat(32768) },
    { sourceIds: ["selected"], text: syntheticSource },
  ]) {
    await assert.rejects(() => fixture.runtime.call("context_prepare", input, signal()));
  }
  const receipt = await fixture.prepare();
  assert.equal(receipt.schemaVersion, 2);
  if (receipt.schemaVersion !== 2) throw new Error("Expected a pipeline receipt.");
  const encoded = JSON.stringify(receipt);
  assert.equal(receipt.status, "pending");
  assert.equal(receipt.readiness, "ready");
  assert.ok(!encoded.includes("PRIVATE_SOURCE_SENTINEL") && !encoded.includes("synthetic.log") && !encoded.includes(fixture.workspace));
  assert.ok(Buffer.byteLength(encoded) < 8_448);
  const bound = { anchor: receipt.binding.anchorCaseHandle, binding: receipt.binding };
  const facts = FactsSchema.parse(await fixture.runtime.call("context_facts", bound, signal()));
  assert.equal(facts.signals.signals.length, 7);
  assert.equal(facts.reduction.originalBytes, receipt.original.utf8Bytes);
  assert.equal(facts.modelFit.automaticRouting, false);
  assert.ok(!JSON.stringify(facts).includes("PRIVATE_SOURCE_SENTINEL"));
  const page = PageSchema.parse(await fixture.runtime.call("context_inspect", { ...bound, request: { section: "evidence" } }, signal()));
  assert.ok(!JSON.stringify(page).includes("PRIVATE_SOURCE_SENTINEL"));
  assert.ok(page.items.length <= 25);
  await assert.rejects(() => fixture.runtime.call("context_retrieve", { ...bound, request: { view: "prepared" } }, signal()), /disabled/);
  await assert.rejects(() => fixture.runtime.call("context_approve", bound, signal()), /no machine approval/);
  await assert.rejects(() => fixture.runtime.call("context_handoff", { ...bound, decisionId: randomUUID() }, signal()), /No model or provider is guessed/);
});

test("configured-source freshness uses exact hashes and always returns the sufficiency-scored receipt", async (context) => {
  const fixture = await pluginFixture(context);
  const receipt = await fixture.prepare();
  assert.equal(receipt.schemaVersion, 2);
  if (receipt.schemaVersion !== 2) throw new Error("Expected a pipeline receipt.");
  const bound = { anchor: receipt.binding.anchorCaseHandle, binding: receipt.binding };
  const current = FreshnessSchema.parse(await fixture.runtime.call("context_freshness", bound, signal()));
  assert.equal(current.kind, "context-overflow-freshness");
  assert.equal(current.status, "match");
  assert.deepEqual(current.comparison.captured, current.comparison.current);
  assert.deepEqual(current.comparison.differences, []);
  const currentReceipt = current.receipt as typeof receipt;
  assert.equal(currentReceipt.schemaVersion, 2);
  if (currentReceipt.schemaVersion !== 2) throw new Error("Expected a pipeline receipt.");
  assert.equal(currentReceipt.evidenceCoverage.coverage, receipt.evidenceCoverage.coverage);
  assert.deepEqual(current.sources, [{ id: "selected", status: "match", capturedHash: receipt.sources[0]?.hash, currentHash: receipt.sources[0]?.hash }]);

  await writeFile(join(fixture.workspace, "synthetic.log"), `${syntheticSource}ERROR changed after capture\n`);
  const stale = FreshnessSchema.parse(await fixture.runtime.call("context_freshness", bound, signal()));
  assert.equal(stale.status, "mismatch");
  const staleReceipt = stale.receipt as typeof receipt;
  assert.equal(staleReceipt.schemaVersion, 2);
  if (staleReceipt.schemaVersion !== 2) throw new Error("Expected a pipeline receipt.");
  assert.ok((staleReceipt.evidenceCoverage.coverage ?? 0)
    < (receipt.evidenceCoverage.coverage ?? 0));
  assert.equal((stale.sources as { status: string }[])[0]?.status, "mismatch");
  assert.equal(stale.comparison.differences[0]?.field, "source-content-hash");
  const encoded = JSON.stringify(stale);
  assert.ok(!encoded.includes("PRIVATE_SOURCE_SENTINEL") && !encoded.includes(fixture.workspace));
});

test("scoped preparation uses configured ranges and returns the canonical sufficiency score", async (context) => {
  const fixture = await pluginFixture(context);
  await writeFile(join(fixture.workspace, "synthetic.log"), "ERROR selected\n" + "INFO repeated\n".repeat(80));
  const selectedEnd = "ERROR selected\n".length;
  const receipt = ReceiptSchema.parse(await fixture.runtime.call("context_prepare_scoped", {
    sourceIds: ["selected"],
    ranges: [{ sourceId: "selected", start: 0, end: selectedEnd, role: "selected" }],
    options: { neighborLines: 0 },
  }, signal()));
  assert.equal(receipt.schemaVersion, 2);
  if (receipt.schemaVersion !== 2) throw new Error("Expected a pipeline receipt.");
  assert.equal(receipt.status, "pending");
  assert.equal(typeof receipt.evidenceCoverage.coverage, "number");
  const store = await FileSystemStore.open(fixture.config.value.store, { create: false });
  const loaded = await loadPreparedContext(store, receipt.binding.anchorCaseHandle);
  assert.equal(loaded.root.schemaVersion, 3);
  assert.ok(loaded.document.context.transformations.some((record) => record.operation === "scope-omission"));
  assert.ok(!JSON.stringify(receipt).includes(fixture.workspace));
});

test("configured prepare flows resolve bug-fix sources only inside the authorized workspace", async (context) => {
  const fixture = await pluginFixture(context);
  await mkdir(join(fixture.workspace, "src"));
  await writeFile(join(fixture.workspace, "src", "app.ts"), "export const value = 1;\n");
  const diagnostic = "src/app.ts(12,3): error TS2322: Type 'string' is not assignable to type 'number'.\n";
  await writeFile(join(fixture.workspace, "synthetic.log"), diagnostic);

  const prepared = ReceiptSchema.parse(await fixture.runtime.call("context_prepare", {
    sourceIds: ["selected"],
    request: "Fix this build failure.",
    intent: "implement",
    options: { neighborLines: 0 },
  }, signal()));
  assert.equal(primaryFailurePointStatus(prepared), "satisfied");

  const scoped = ReceiptSchema.parse(await fixture.runtime.call("context_prepare_scoped", {
    sourceIds: ["selected"],
    request: "Fix this build failure.",
    intent: "implement",
    ranges: [{ sourceId: "selected", start: 0, end: diagnostic.length, role: "selected" }],
    options: { neighborLines: 0 },
  }, signal()));
  assert.equal(primaryFailurePointStatus(scoped), "satisfied");
});

test("configured source resolution refuses ambiguous and missing bug-fix targets", async (context) => {
  const ambiguous = await pluginFixture(context);
  await mkdir(join(ambiguous.workspace, "first"));
  await mkdir(join(ambiguous.workspace, "second"));
  await writeFile(join(ambiguous.workspace, "first", "app.ts"), "export const first = 1;\n");
  await writeFile(join(ambiguous.workspace, "second", "app.ts"), "export const second = 2;\n");
  await writeFile(
    join(ambiguous.workspace, "synthetic.log"),
    "app.ts(12,3): error TS2322: Type 'string' is not assignable to type 'number'.\n",
  );
  const ambiguousReceipt = ReceiptSchema.parse(await ambiguous.runtime.call("context_prepare", {
    sourceIds: ["selected"],
    request: "Fix this build failure.",
    intent: "implement",
    options: { neighborLines: 0 },
  }, signal()));
  assert.equal(primaryFailurePointStatus(ambiguousReceipt), "absent");

  const missing = await pluginFixture(context);
  await writeFile(
    join(missing.workspace, "synthetic.log"),
    "missing.ts(12,3): error TS2322: Type 'string' is not assignable to type 'number'.\n",
  );
  const missingReceipt = ReceiptSchema.parse(await missing.runtime.call("context_prepare", {
    sourceIds: ["selected"],
    request: "Fix this build failure.",
    intent: "implement",
    options: { neighborLines: 0 },
  }, signal()));
  assert.equal(primaryFailurePointStatus(missingReceipt), "absent");
});

test("configured-source mismatch invalidates approved handoff before the provider starts", async (context) => {
  let starts = 0;
  const adapter: FreshContextAdapter = {
    model: "deterministic-freshness-fake",
    async run(prompt) {
      starts += 1;
      await prompt();
      return "unreachable";
    },
  };
  const fixture = await pluginFixture(context, false, adapter);
  const receipt = await fixture.prepare();
  const store = await FileSystemStore.open(fixture.config.value.store, { create: false });
  const approved = await recordUserDecision(store, receipt.binding.anchorCaseHandle, receipt.binding, "approve");
  const decisionId = approved.state.decision?.id;
  assert.ok(decisionId);
  await writeFile(join(fixture.workspace, "synthetic.log"), `${syntheticSource}ERROR stale source\n`);
  await assert.rejects(() => fixture.runtime.call("context_handoff", {
    anchor: receipt.binding.anchorCaseHandle,
    binding: approved.binding,
    decisionId,
  }, signal()), /source.*changed|freshness|stale/i);
  assert.equal(starts, 0);
});

test("configured retrieval is bounded, scalar-safe and exact after durable restart; status/inspection do not invalidate synthetic approval", async (context) => {
  const fixture = await pluginFixture(context, true);
  const receipt = await fixture.prepare();
  const anchor = receipt.binding.anchorCaseHandle;
  const store = await FileSystemStore.open(fixture.config.value.store, { create: false });
  // Synthetic trusted-adapter test only. Production machine paths never grant.
  const granted = await recordUserDecision(store, anchor, receipt.binding, "approve");
  const approved = await inspectReceipt(store, anchor);
  await fixture.runtime.close();
  const reopened = createToolRuntime(fixture.config);
  context.after(() => reopened.close());
  const again = ReceiptSchema.parse(await reopened.call("context_receipt", { anchor }, signal()));
  assert.deepEqual(again.binding, approved.binding);
  assert.equal(again.status, "approved");
  const parts: Buffer[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page = RetrievalPageSchema.parse(await reopened.call("context_retrieve", {
      anchor, binding: granted.binding, request: { view: "original", sourceId: "selected", offset, limit: 127 }, encoding: "base64",
    }, signal()));
    parts.push(Buffer.from(page.content, "base64"));
    offset = page.nextOffset;
  }
  assert.equal(Buffer.concat(parts).toString("utf8"), syntheticSource);
  assert.deepEqual((await inspectReceipt(store, anchor)).binding, approved.binding);
  await assert.rejects(() => reopened.call("context_retrieve", {
    anchor, binding: granted.binding, request: { view: "original", sourceId: "foreign" },
  }, signal()), /does not belong/);
});

test("shared scoped intake rejects traversal, junctions and directory replacement while preserving selected bytes", async (context) => {
  const fixture = await pluginFixture(context);
  const scope = await LocalFileScope.open(fixture.workspace);
  const content = "\ufeffERROR synthetic \u{1f600}\0\r\n";
  await writeFile(join(fixture.workspace, "synthetic.log"), content);
  const intake = await ingest({ sources: [{ kind: "file", id: "selected", path: "synthetic.log" }], request: null }, undefined, { fileScope: scope });
  assert.equal(intake.sources[0]?.artifact.content, content);
  assert.equal(intake.sources[0]?.artifact.hash, hashText(content));
  assert.equal(intake.sources[0]?.artifact.metadata.path, "synthetic.log");
  const outside = join(fixture.directory, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "secret.log"), "MUST_NOT_READ");
  await symlink(outside, join(fixture.workspace, "redirect"), process.platform === "win32" ? "junction" : "dir");
  for (const path of ["../outside/secret.log", join(outside, "secret.log"), join("redirect", "secret.log")]) {
    await assert.rejects(() => scope.file(path), ScopeError);
  }
  await rename(fixture.workspace, `${fixture.workspace}-old`);
  await mkdir(fixture.workspace);
  await writeFile(join(fixture.workspace, "synthetic.log"), "replacement");
  await assert.rejects(() => scope.file("synthetic.log"), ScopeError);
});

test("approved handoff sends only exact frozen payload to a labeled deterministic fake and never mutates approval", async () => {
  const store = new MemoryReviewStore();
  const preparation = await prepareContext(intakeOf([{ id: "synthetic", content: syntheticSource }], "diagnose"), store, { neighborLines: 0 });
  const review = await startReview(store, preparation.caseHandle);
  let starts = 0;
  let received = "";
  const adapter: FreshContextAdapter = { model: "deterministic-test-fake", async run(prompt) { starts++; received = await prompt(); return "Labeled deterministic fake response."; } };
  const pending = { anchor: preparation.caseHandle, binding: review.binding, decisionId: randomUUID() };
  await assert.rejects(() => approvedHandoff(store, pending, adapter, signal()), /no current user-issued approval/);
  assert.equal(starts, 0);
  const approved = await recordUserDecision(store, preparation.caseHandle, review.binding, "approve");
  assert.ok(approved.state.decision);
  const input = { ...pending, binding: approved.binding, decisionId: approved.state.decision.id };
  const before = store.snapshotJournals();
  const response = await approvedHandoff(store, input, adapter, signal());
  assert.equal(received, preparation.document.context.preparedText);
  assert.equal(response.response.text, "Labeled deterministic fake response.");
  assert.deepEqual(store.snapshotJournals(), before);
  assert.equal(starts, 1);
  await assert.rejects(() => approvedHandoff(store, { ...input, prompt: "UNAPPROVED_PROMPT" }, adapter, signal()));
  await assert.rejects(() => approvedHandoff(store, { ...input, anchor: `blob:sha256:${"0".repeat(64)}` }, adapter, signal()));
  await assert.rejects(() => approvedHandoff(store, { ...input, binding: { ...input.binding, generation: randomUUID() } }, adapter, signal()));
  await assert.rejects(() => approvedHandoff(store, { ...input, decisionId: randomUUID() }, adapter, signal()));
  assert.equal(starts, 1);
  const changing: FreshContextAdapter = { model: "deterministic-test-fake", async run(prompt) {
    await reprepareReview(store, preparation.caseHandle, approved.binding);
    return prompt();
  } };
  await assert.rejects(() => approvedHandoff(store, input, changing, signal()), /changed/);
});

test("an approved handoff returns an answer receipt that resolves the answer's own claims against the exact bytes it was shown", async () => {
  const store = new MemoryReviewStore();
  const preparation = await prepareContext(intakeOf([{ id: "synthetic", content: syntheticSource }], "diagnose"), store, { neighborLines: 0 });
  const review = await startReview(store, preparation.caseHandle);
  const approved = await recordUserDecision(store, preparation.caseHandle, review.binding, "approve");
  assert.ok(approved.state.decision);
  const input = { anchor: preparation.caseHandle, binding: approved.binding, decisionId: approved.state.decision.id };
  const shown = preparation.document.context.preparedText;
  const quote = shown.split("\n").filter((line) => line.trim().length > 12 && line.length <= 200).sort((a, b) => b.length - a.length)[0] ?? "";
  assert.ok(quote.length > 0, "the prepared context must contain a quotable line");
  const answering = (citations: unknown[]): FreshContextAdapter => ({
    model: "deterministic-test-fake",
    async run(prompt) { await prompt(); return JSON.stringify({ status: "diagnosed", citations }); },
  });

  const honest = await approvedHandoff(store, input, answering([{ sourceId: "synthetic", quote, occurrence: 1 }]), signal());
  assert.equal(honest.grounding.status, "grounded");
  assert.deepEqual(honest.grounding.claims, { total: 1, supported: 1, unsupported: 0 });

  const invented = await approvedHandoff(store, input, answering([
    { sourceId: "synthetic", quote, occurrence: 1 },
    { sourceId: "synthetic", quote: "TimeoutException: the settlement batch expired after 30s.", occurrence: 1 },
  ]), signal());
  assert.equal(invented.grounding.status, "ungrounded");
  assert.deepEqual(invented.grounding.claims, { total: 2, supported: 1, unsupported: 1 });
  assert.equal(invented.grounding.unsupported[0]?.reason, "absent-from-approved-context");

  // An answer that makes no checkable claim abstains; it is never called grounded.
  const prose = await approvedHandoff(store, input, { model: "deterministic-test-fake", async run(prompt) { await prompt(); return "The delimiter is wrong."; } }, signal());
  assert.equal(prose.grounding.status, "unstructured");
  assert.deepEqual(prose.grounding.claims, { total: 0, supported: 0, unsupported: 0 });
});

test("unsafe, tampered and cancelled handoffs fail closed; provider failures and oversized responses are explicit", async () => {
  const store = new MemoryReviewStore();
  const prepared = await prepareContext(intakeOf([{ id: "synthetic", content: "unknown source" }], "diagnose"), store);
  const unsafe = await startReview(store, prepared.caseHandle);
  let calls = 0;
  const fake: FreshContextAdapter = { model: "deterministic-test-fake", async run(prompt) { calls++; await prompt(); return "response"; } };
  await assert.rejects(() => approvedHandoff(store, { anchor: prepared.caseHandle, binding: unsafe.binding, decisionId: randomUUID() }, fake, signal()));
  const ready = await prepareContext(intakeOf([{ id: "synthetic", content: syntheticSource }], "diagnose"), store);
  const review = await startReview(store, ready.caseHandle);
  const approved = await recordUserDecision(store, ready.caseHandle, review.binding, "approve");
  assert.ok(approved.state.decision);
  const input = { anchor: ready.caseHandle, binding: approved.binding, decisionId: approved.state.decision.id };
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(() => approvedHandoff(store, input, fake, abort.signal), { name: "AbortError" });
  const good = await store.getPackage(ready.caseHandle);
  const changed = structuredClone(ready.document);
  changed.context.preparedText += "UNAPPROVED";
  store.packages.set(ready.caseHandle, Buffer.from(JSON.stringify(changed)));
  await assert.rejects(() => approvedHandoff(store, input, fake, signal()));
  store.packages.set(ready.caseHandle, good);
  assert.equal(calls, 0);
  for (const output of ["", "\ud800", "x".repeat(65537)]) {
    await assert.rejects(() => approvedHandoff(store, input, { model: fake.model, async run(prompt) { await prompt(); return output; } }, signal()));
  }
  const failure = new Error("PRIVATE_RAW_PROVIDER_ERROR");
  await assert.rejects(() => approvedHandoff(store, input, { model: fake.model, async run() { throw failure; } }, signal()), (error) => error === failure);
  assert.ok(!JSON.stringify(publicError(failure)).includes("PRIVATE_RAW_PROVIDER_ERROR"));
  await assert.rejects(() => approvedHandoff(store, input, { model: fake.model, async run(prompt) { await prompt(); return prompt(); } }, signal()), /Only one approved prompt/);
});

test("tool restore and reprepare explicitly advance review generations and cannot preserve an earlier decision", async (context) => {
  const fixture = await pluginFixture(context);
  const receipt = await fixture.prepare();
  const anchor = receipt.binding.anchorCaseHandle;
  const store = await FileSystemStore.open(fixture.config.value.store, { create: false });
  const loaded = await loadPreparedContext(store, anchor);
  const transformationId = loaded.document.context.transformations[0]?.id;
  assert.ok(transformationId);
  const next = ReceiptSchema.parse(await fixture.runtime.call("context_restore", { anchor, binding: receipt.binding, transformationId }, signal()));
  assert.notEqual(next.binding.caseHandle, anchor);
  assert.notEqual(next.binding.generation, receipt.binding.generation);
  const again = ReceiptSchema.parse(await fixture.runtime.call("context_reprepare", { anchor, binding: next.binding }, signal()));
  assert.equal(again.binding.payloadDigest, next.binding.payloadDigest);
  assert.notEqual(again.binding.generation, next.binding.generation);
  await assert.rejects(() => fixture.runtime.call("context_restore", { anchor, binding: receipt.binding, transformationId }, signal()), /changed/);
  await fixture.runtime.call("context_revoke", { anchor, binding: again.binding }, signal());
  await assert.rejects(() => fixture.runtime.call("context_receipt", { anchor }, signal()), /changed/);
  const file = join(fixture.workspace, "synthetic.log");
  assert.equal(await readFile(file, "utf8"), syntheticSource);
});
