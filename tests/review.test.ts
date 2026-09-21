import assert from "node:assert/strict";
import test from "node:test";
import { hashText } from "@context-overflow/core";
import { prepareContext } from "@context-overflow/reducer";
import {
  REVIEW_LIMITS, ReviewError, addEvidenceReview, consumeApprovedReview, createReceiptSummary, formatReceipt,
  inspectReceipt, receiptPage, reprepareReview, restoreReview, retrieveReviewContent, reviewText, revokeReview,
  safeDisplay, startReview,
} from "@context-overflow/review";
import { recordUserDecision } from "@context-overflow/review/interactive";
import { DEMO_SCENARIO } from "@context-overflow/eval";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryReviewStore } from "./review-helpers.ts";

async function ready(store = new MemoryReviewStore(), content = "ERROR synthetic repeat\n".repeat(80)) {
  const preparation = await prepareContext(intakeOf([{ id: "source", content }], "diagnose"), store, { neighborLines: 0 });
  const review = await startReview(store, preparation.caseHandle);
  return { store, preparation, review, anchor: preparation.caseHandle };
}

test("receipt summary is bounded and truthful; ledgers and exact source/payload/omission views are separately paged", async () => {
  const { store, preparation, review, anchor } = await ready();
  const summary = createReceiptSummary(review);
  assert.equal(summary.schemaVersion, 1);
  if (summary.schemaVersion !== 1) throw new Error("Expected a legacy receipt.");
  assert.equal(summary.status, "pending");
  assert.equal(summary.decision, null);
  assert.equal(summary.readiness.status, "ready");
  assert.equal(summary.gate.method, "evidence-gate-v1");
  assert.equal(summary.gate.inputs.readiness, summary.readiness.status);
  assert.equal(summary.gate.inputs.evidenceCount, summary.counts.evidence);
  assert.equal(summary.signals.method, "developer-signals-v1");
  assert.equal(summary.signals.signals.length, 7);
  assert.ok(summary.signals.signals.every((signal) => ["present", "partial", "absent", "not-applicable"].includes(signal.status)));
  assert.equal(summary.diagnostics.method, "diagnostic-facts-v1");
  assert.equal(summary.completeness.method, "cq03-completeness-v1");
  assert.equal(summary.completeness.sources.length, summary.counts.sources);
  assert.equal(summary.repetition.method, "cq04-repetition-v1");
  assert.equal(summary.repetition.groupCount, summary.repetition.foldableCount + summary.repetition.nonFoldableCount);
  assert.equal(summary.binding.packageDigest, hashText(JSON.stringify(preparation.document)));
  assert.equal(summary.binding.payloadDigest, hashText(preparation.document.context.preparedText));
  assert.deepEqual(summary.tokenChange, preparation.document.tokenChange);
  assert.equal(summary.counts.evidence, preparation.document.context.evidenceManifest.length);
  assert.ok(summary.counts.storedEvidence > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) < 8_192);
  assert.match(formatReceipt(summary), /estimate.*model family unspecified/);
  assert.match(formatReceipt(summary), /Gate: gather-more-evidence/);
  assert.match(formatReceipt(summary), /Evidence sufficiency: \d+%/);
  const pages = await Promise.all(["evidence", "transformations", "warnings", "mappings", "retrieval", "restorations"].map(async (section) => {
    if (section !== "evidence" && section !== "transformations" && section !== "warnings" && section !== "mappings" && section !== "retrieval" && section !== "restorations") throw new Error("Unknown section");
    return receiptPage(store, anchor, review.binding, { section, offset: 0, limit: 2 });
  }));
  for (const page of pages) {
    assert.ok(page.items.length <= 2);
    assert.deepEqual(page.binding, summary.binding);
  }
  assert.equal("content" in (pages[0]?.items[0] ?? {}), false);
  const text = await reviewText(store, anchor, review.binding, { view: "prepared", offset: 0, limit: 16_384 });
  assert.equal(text.text, preparation.document.context.preparedText);
  const omission = preparation.document.context.transformations[0];
  assert.ok(omission);
  const raw = await retrieveReviewContent(store, anchor, review.binding, { kind: "omission", transformationId: omission.id });
  assert.equal(hashText(Buffer.from(raw).toString("utf8")), omission.retrievalHandle.slice(5));
});

test("explicitly truncated diagnostics keep the sufficiency score visible and block readiness", async () => {
  const { review } = await ready(new MemoryReviewStore(), [
    "TypeError: synthetic failure",
    "    at run (/src/demo.ts:7:3)",
    "[output truncated]",
    "Command: npm test",
    "",
  ].join("\n"));
  const summary = createReceiptSummary(review);
  assert.equal(summary.schemaVersion, 1);
  if (summary.schemaVersion !== 1) throw new Error("Expected a legacy receipt.");
  assert.equal(summary.readiness.status, "needs-evidence");
  assert.equal(summary.gate.inputs.readiness, "needs-evidence");
  assert.equal(summary.gate.decision, "gather-more-evidence");
  assert.equal(summary.gate.sufficiency.score, summary.gate.sufficiency.percent / 100);
  assert.match(summary.gate.sufficiency.statement, /^Evidence sufficiency: \d+%/);
  assert.ok(summary.gate.sufficiency.blockers.some((blocker) => /missing trace, fence or diff context/i.test(blocker)));
  assert.match(formatReceipt(summary), /Evidence sufficiency: \d+%/);
});

test("approval is explicit, exactly bound and frozen; read-only inspection and consumption never write or reset it", async () => {
  const { store, preparation, review, anchor } = await ready();
  await assert.rejects(() => consumeApprovedReview(store, anchor, review.binding, "not-a-decision"), /no current user-issued approval/);
  assert.equal("recordUserDecision" in await import("@context-overflow/review"), false, "Machine-facing main export cannot grant approval.");
  const approved = await recordUserDecision(store, anchor, review.binding, "approve");
  const id = approved.state.decision?.id;
  assert.ok(id);
  const before = store.snapshotJournals();
  assert.equal((await inspectReceipt(store, anchor)).status, "approved");
  await receiptPage(store, anchor, approved.binding, { section: "evidence", offset: 0, limit: 5 });
  await reviewText(store, anchor, approved.binding, { view: "original", sourceId: "source", offset: 0, limit: 8_192 });
  const consumed = await consumeApprovedReview(store, anchor, approved.binding, id);
  assert.equal(consumed.preparedText, preparation.document.context.preparedText);
  assert.ok(Object.isFrozen(consumed) && Object.isFrozen(consumed.approval) && Object.isFrozen(consumed.approval.binding.anchorPreparation));
  assert.deepEqual(store.snapshotJournals(), before);
  await assert.rejects(() => consumeApprovedReview(store, anchor, { ...approved.binding, payloadDigest: `sha256:${"0".repeat(64)}` }, id), /changed/);
  await assert.rejects(() => consumeApprovedReview(store, anchor, approved.binding, "wrong-id"), /no current user-issued approval/);
});

test("restore, identical re-preparation, explicit restart, rejection and revocation supersede old decisions", async () => {
  const { store, preparation, review, anchor } = await ready();
  let current = await recordUserDecision(store, anchor, review.binding, "approve");
  const old = current;
  assert.ok(old.state.decision);
  const omission = preparation.document.context.transformations[0];
  assert.ok(omission);
  current = await restoreReview(store, anchor, current.binding, omission.id);
  assert.notEqual(current.binding.caseHandle, old.binding.caseHandle);
  assert.notEqual(current.binding.generation, old.binding.generation);
  assert.equal(current.state.status, "pending");
  await assert.rejects(() => consumeApprovedReview(store, anchor, old.binding, old.state.decision!.id), /changed/);
  const restoredCase = current.binding.caseHandle;
  const beforeReprepare = await recordUserDecision(store, anchor, current.binding, "approve");
  current = await reprepareReview(store, anchor, beforeReprepare.binding);
  assert.equal(current.binding.caseHandle, restoredCase);
  assert.equal(current.binding.payloadDigest, beforeReprepare.binding.payloadDigest);
  assert.notEqual(current.binding.generation, beforeReprepare.binding.generation);
  assert.ok(current.binding.casePreparation.revision > beforeReprepare.binding.casePreparation.revision);
  await assert.rejects(() => consumeApprovedReview(store, anchor, beforeReprepare.binding, beforeReprepare.state.decision!.id), /changed/);
  const beforeRestart = await recordUserDecision(store, anchor, current.binding, "approve");
  current = await startReview(store, anchor);
  assert.equal(current.binding.caseHandle, restoredCase);
  assert.equal(current.preparation.root.schemaVersion === 2 && current.preparation.root.restorations.length, 1);
  await assert.rejects(() => consumeApprovedReview(store, anchor, beforeRestart.binding, beforeRestart.state.decision!.id), /changed/);
  const beforeReject = await recordUserDecision(store, anchor, current.binding, "approve");
  current = await recordUserDecision(store, anchor, beforeReject.binding, "reject");
  assert.equal(current.state.status, "rejected");
  assert.equal(current.state.decision, null);
  await assert.rejects(() => consumeApprovedReview(store, anchor, beforeReject.binding, beforeReject.state.decision!.id), /changed/);
  current = await recordUserDecision(store, anchor, current.binding, "approve");
  await revokeReview(store, anchor, current.binding);
  await assert.rejects(() => inspectReceipt(store, anchor), /changed/);
});

test("human-added evidence creates a fresh pending case, invalidates approval and reports a stronger gate", async () => {
  const store = new MemoryReviewStore();
  const preparation = await prepareContext(intakeOf([
    { id: DEMO_SCENARIO.dump.id, content: DEMO_SCENARIO.dump.text },
    { id: DEMO_SCENARIO.tests.id, content: DEMO_SCENARIO.tests.text },
  ], "diagnose"), store, { neighborLines: 0 });
  const review = await startReview(store, preparation.caseHandle);
  const before = createReceiptSummary(review);
  assert.equal(before.schemaVersion, 1);
  if (before.schemaVersion !== 1) throw new Error("Expected a legacy receipt.");
  const added = await addEvidenceReview(store, preparation.caseHandle, review.binding, {
    id: DEMO_SCENARIO.missing.id,
    name: DEMO_SCENARIO.missing.filename,
    content: DEMO_SCENARIO.missing.text,
  });
  const after = createReceiptSummary(added);
  assert.equal(after.schemaVersion, 1);
  if (after.schemaVersion !== 1) throw new Error("Expected a legacy receipt.");
  assert.equal(after.status, "pending");
  assert.equal(after.counts.sources, before.counts.sources + 1);
  assert.ok(after.gate.sufficiency.percent > before.gate.sufficiency.percent);
  assert.ok(!after.gate.sufficiency.namedButAbsent.some((entry) => entry.basename === DEMO_SCENARIO.missing.filename.toLowerCase()));
  assert.equal(added.preparation.root.schemaVersion, 1, "Adding evidence starts a fresh case rather than carrying old restorations.");
  assert.equal(added.preparation.root.intake.sources.at(-1)?.artifact.metadata.origin, "local-review-upload");
  await assert.rejects(() => recordUserDecision(store, preparation.caseHandle, review.binding, "reject"), /changed/);

  const approvable = await ready(new MemoryReviewStore());
  const approved = await recordUserDecision(approvable.store, approvable.anchor, approvable.review.binding, "approve");
  assert.ok(approved.state.decision);
  await addEvidenceReview(approvable.store, approvable.anchor, approved.binding, {
    id: "extra",
    name: "extra.log",
    content: "ERROR additional evidence\n",
  });
  await assert.rejects(
    () => consumeApprovedReview(approvable.store, approvable.anchor, approved.binding, approved.state.decision!.id),
    /changed/,
  );
  await assert.rejects(
    () => addEvidenceReview(store, preparation.caseHandle, after.binding, {
      id: DEMO_SCENARIO.missing.id,
      name: "duplicate.txt",
      content: "ERROR duplicate\n",
    }),
    /already belongs/,
  );
});

test("ordinary prep with identical bytes advances the durable epoch, including after a restored-case review", async () => {
  const { store, preparation, review, anchor } = await ready();
  const approved = await recordUserDecision(store, anchor, review.binding, "approve");
  const again = await prepareContext(preparation.root.intake, store, preparation.root.options);
  assert.equal(again.caseHandle, preparation.caseHandle);
  assert.equal(again.document.context.preparedText, preparation.document.context.preparedText);
  const afterPrep = store.snapshotJournals();
  await assert.rejects(() => inspectReceipt(store, anchor), /changed/);
  await assert.rejects(() => consumeApprovedReview(store, anchor, approved.binding, approved.state.decision!.id), /changed/);
  assert.deepEqual(store.snapshotJournals(), afterPrep, "Read-only failures must not append revisions.");
  const fresh = await startReview(store, anchor);
  const omission = fresh.preparation.document.context.transformations[0];
  assert.ok(omission);
  const restored = await restoreReview(store, anchor, fresh.binding, omission.id);
  const restoredApproved = await recordUserDecision(store, anchor, restored.binding, "approve");
  await prepareContext(preparation.root.intake, store, preparation.root.options);
  await assert.rejects(() => consumeApprovedReview(store, anchor, restoredApproved.binding, restoredApproved.state.decision!.id), /changed/);
});

test("one active review per store invalidates old decisions across alternative anchors and stale tabs", async () => {
  const { store, review, anchor } = await ready();
  const approved = await recordUserDecision(store, anchor, review.binding, "approve");
  const other = await prepareContext(intakeOf([{ id: "other", content: "ERROR another synthetic case\n" }], "diagnose"), store);
  await startReview(store, other.caseHandle);
  await assert.rejects(() => recordUserDecision(store, anchor, approved.binding, "approve"), /changed/);
  await assert.rejects(() => consumeApprovedReview(store, anchor, approved.binding, approved.state.decision!.id), /changed/);
});

test("unsafe readiness is authoritative and cannot be bypassed by controls or an approved field", async () => {
  for (const content of [
    "unrecognized synthetic content",
    "INFO overall result: passed\nERROR synthetic\nINFO overall result: failed\n",
    "TypeError: synthetic\n    at incomplete (\n",
  ]) {
    const { store, review, anchor } = await ready(new MemoryReviewStore(), content);
    assert.notEqual(review.preparation.document.context.readiness.status, "ready");
    await assert.rejects(() => recordUserDecision(store, anchor, review.binding, "approve"),
      (error: unknown) => error instanceof ReviewError && error.code === "unsafe-readiness");
    const reopened = await startReview(store, anchor);
    const rejected = await recordUserDecision(store, anchor, reopened.binding, "reject");
    assert.equal(rejected.state.status, "rejected");
    const raw = JSON.parse(Buffer.from(await store.getPackage(anchor)).toString("utf8"));
    raw.approved = true;
    store.packages.set(anchor, Buffer.from(JSON.stringify(raw)));
    const before = store.snapshotJournals();
    await assert.rejects(() => inspectReceipt(store, anchor), /contract/);
    assert.deepEqual(store.snapshotJournals(), before);
  }
});

test("edited identity/payload/missing blobs refuse an old approval and never return an earlier successful result", async () => {
  const { store, review, anchor } = await ready();
  const approved = await recordUserDecision(store, anchor, review.binding, "approve");
  const saved = await store.getPackage(anchor);
  for (const mutate of [
    (doc: typeof review.preparation.document) => { doc.context.preparedText += "\n<script>synthetic</script>"; },
    (doc: typeof review.preparation.document) => { doc.context.id = "foreign-context"; },
    (doc: typeof review.preparation.document) => { doc.caseHandle = `blob:sha256:${"0".repeat(64)}`; },
  ]) {
    const document = structuredClone(review.preparation.document);
    mutate(document);
    store.packages.set(anchor, Buffer.from(JSON.stringify(document)));
    await assert.rejects(() => consumeApprovedReview(store, anchor, approved.binding, approved.state.decision!.id));
    store.packages.set(anchor, Buffer.from(saved));
  }
  const omitted = approved.preparation.document.context.transformations[0];
  assert.ok(omitted);
  store.blobs.delete(omitted.retrievalHandle);
  await assert.rejects(() => consumeApprovedReview(store, anchor, approved.binding, approved.state.decision!.id), /missing/);
  await assert.rejects(() => startReview(store, anchor), /missing/);
  await assert.rejects(() => inspectReceipt(store, anchor), /changed/, "A failed explicit reopen does not retain the previous successful approval.");
});

test("concurrent decision/restore uses one atomic revision winner; a failed restore leaves no old approval fallback", async () => {
  const { store, review, anchor } = await ready();
  const omission = review.preparation.document.context.transformations[0];
  assert.ok(omission);
  const results = await Promise.allSettled([
    recordUserDecision(store, anchor, review.binding, "approve"),
    restoreReview(store, anchor, review.binding, omission.id),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  await assert.rejects(() => recordUserDecision(store, anchor, review.binding, "approve"), /changed/);
  const fresh = await startReview(store, anchor);
  const left = fresh.preparation.document.context.transformations[0];
  if (left !== undefined) {
    const approved = await recordUserDecision(store, anchor, fresh.binding, "approve");
    store.failPackage = true;
    await assert.rejects(() => restoreReview(store, anchor, approved.binding, left.id), /publication failed/);
    await assert.rejects(() => consumeApprovedReview(store, anchor, approved.binding, approved.state.decision!.id), /changed/);
  }
});

test("bounded large ledgers omit raw span bodies, and exact Unicode/ANSI/secret text stays inert and local", async () => {
  const secret = "<script>globalThis.syntheticLeaked = true</script> synthetic_token=NOT_A_REAL_SECRET";
  const content = "\ufeffERROR " + secret + "\0\u001b]0;fake approval\u0007\r\n" + "ERROR x\n".repeat(8_000);
  const { store, review, anchor } = await ready(new MemoryReviewStore(), content);
  const summary = await inspectReceipt(store, anchor);
  assert.ok(summary.counts.evidence >= 8_000);
  assert.equal(JSON.stringify(summary).includes(secret), false);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) < REVIEW_LIMITS.maxResponseBytes);
  const page = await receiptPage(store, anchor, review.binding, { section: "evidence", offset: 7_995, limit: 5 });
  assert.equal(page.items.length, 5);
  assert.equal(JSON.stringify(page).includes(secret), false);
  await assert.rejects(() => receiptPage(store, anchor, review.binding, { section: "evidence", offset: 0, limit: 101 }));
  const exact = await retrieveReviewContent(store, anchor, review.binding, { kind: "handle", handle: summary.sources[0]!.handle });
  assert.deepEqual(Buffer.from(exact), Buffer.from(content));
  assert.equal(safeDisplay(content).includes("\u001b"), false);
  assert.equal(safeDisplay(content).includes("\0"), false);
  assert.ok(safeDisplay(content).includes("\\u001b"));
  assert.equal(safeDisplay("\u202e"), "\\u202e");

  const scalar = await ready(new MemoryReviewStore(), "ERROR \u{1f600}\r\n");
  const first = await reviewText(scalar.store, scalar.anchor, scalar.review.binding, { view: "original", sourceId: "source", offset: 0, limit: 7 });
  assert.equal(first.text, "ERROR ");
  assert.equal(first.nextOffset, 6);
  const rest = await reviewText(scalar.store, scalar.anchor, scalar.review.binding, { view: "original", sourceId: "source", offset: first.nextOffset!, limit: 4 });
  assert.equal(first.text + rest.text, "ERROR \u{1f600}\r\n");
  await assert.rejects(() => reviewText(scalar.store, scalar.anchor, scalar.review.binding, { view: "original", sourceId: "source", offset: 7, limit: 4 }), /scalar/);
});

test("explicit mutations revoke before a transient package read failure; read-only failures never revoke", async () => {
  for (const action of ["restore", "reprepare", "reject", "approve", "revoke"] as const) {
    const { store, review, anchor } = await ready();
    const approved = await recordUserDecision(store, anchor, review.binding, "approve");
    const omission = approved.preparation.document.context.transformations[0];
    assert.ok(omission);
    store.failNextPackageRead = true;
    if (action === "revoke") {
      await revokeReview(store, anchor, approved.binding);
    } else {
      await assert.rejects(() => action === "restore"
        ? restoreReview(store, anchor, approved.binding, omission.id)
        : action === "reprepare" ? reprepareReview(store, anchor, approved.binding)
          : recordUserDecision(store, anchor, approved.binding, action), /transient package read failed/);
    }
    store.failNextPackageRead = false;
    await assert.rejects(() => consumeApprovedReview(store, anchor, approved.binding, approved.state.decision!.id), /changed/);
  }
  const { store, review, anchor } = await ready();
  const approved = await recordUserDecision(store, anchor, review.binding, "approve");
  const before = store.snapshotJournals();
  store.failNextPackageRead = true;
  await assert.rejects(() => inspectReceipt(store, anchor), /transient package read failed/);
  assert.deepEqual(store.snapshotJournals(), before);
  const after = await inspectReceipt(store, anchor);
  assert.equal(after.status, "approved");
  assert.deepEqual(after.binding, approved.binding);
});
