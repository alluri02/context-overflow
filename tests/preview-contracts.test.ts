import assert from "node:assert/strict";
import test from "node:test";
import { prepareContext } from "@context-overflow/reducer";
import { createReceiptSummary, receiptPage, reviewText, startReview } from "@context-overflow/review";
import { recordUserDecision } from "@context-overflow/review/interactive";
import { assertDecisionTransition, parsePage, parseSummary, parseText } from "../apps/preview/src/ui/api.ts";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryReviewStore } from "./review-helpers.ts";

test("browser transport contracts accept the shared two-phase decision revision without asserting an unvalidated shape", async () => {
  const store = new MemoryReviewStore();
  const prepared = await prepareContext(intakeOf([{ id: "x", content: "ERROR synthetic\n".repeat(50) }], "diagnose"), store);
  const initial = await startReview(store, prepared.caseHandle);
  const summary = createReceiptSummary(initial);
  assert.deepEqual(parseSummary(JSON.parse(JSON.stringify(summary))), summary);
  const { sufficiencyV2: _sufficiencyV2, ...legacySummary } = summary;
  const parsedLegacy = parseSummary(JSON.parse(JSON.stringify(legacySummary)));
  assert.equal(parsedLegacy.sufficiencyV2.status, "unavailable");
  if (parsedLegacy.sufficiencyV2.status !== "unavailable") throw new Error("Expected legacy receipt fallback.");
  assert.equal(parsedLegacy.sufficiencyV2.reason, "legacy-artifact");
  assert.throws(() => parseSummary({ ...summary, gate: undefined }), /incomplete or inconsistent/);
  assert.throws(() => parseSummary({ ...summary, gate: { ...summary.gate, decision: "proceed" } }), /incomplete or inconsistent/);
  assert.throws(() => parseSummary({
    ...summary, gate: { ...summary.gate, inputs: { ...summary.gate.inputs, evidenceCount: 0 } },
  }), /incomplete or inconsistent/);
  assert.throws(() => parseSummary({
    ...summary, gate: { ...summary.gate, statement: "Evidence sufficiency: 100% — trust me." },
  }), /incomplete or inconsistent/);
  const decided = await recordUserDecision(store, prepared.caseHandle, initial.binding, "approve");
  const approved = createReceiptSummary(decided);
  assert.deepEqual(parseSummary(JSON.parse(JSON.stringify(approved))), approved);
  assertDecisionTransition(approved, initial.binding, "approve");
  const forged = structuredClone(approved);
  forged.decision!.reviewedRevision = approved.binding.revision - 1;
  assert.throws(() => parseSummary(forged), /incomplete or inconsistent/);
  assert.throws(() => assertDecisionTransition(approved, { ...initial.binding, generation: approved.decision!.id }, "approve"), /incomplete or inconsistent/);
  const rejected = createReceiptSummary(await recordUserDecision(store, prepared.caseHandle, decided.binding, "reject"));
  assertDecisionTransition(parseSummary(rejected), decided.binding, "reject");
});

test("browser page/text guards bind bounded evidence and full rendered content to exactly the displayed review", async () => {
  const store = new MemoryReviewStore();
  const prepared = await prepareContext(intakeOf([{ id: "x", content: "ERROR synthetic \u{1f600}\0\r\n".repeat(50) }], "diagnose"), store);
  const review = await startReview(store, prepared.caseHandle);
  const pageRequest = { section: "evidence" as const, offset: 0, limit: 25 };
  const page = await receiptPage(store, prepared.caseHandle, review.binding, pageRequest);
  assert.deepEqual(parsePage(JSON.parse(JSON.stringify(page)), review.binding, pageRequest), page);
  const textRequest = { view: "prepared" as const, offset: 0, limit: 8_192 };
  const text = await reviewText(store, prepared.caseHandle, review.binding, textRequest);
  assert.deepEqual(parseText(JSON.parse(JSON.stringify(text)), review.binding, textRequest), text);
  assert.throws(() => parsePage(page, { ...review.binding, revision: review.binding.revision + 1 }, pageRequest), /incomplete or inconsistent/);
  assert.throws(() => parseText({ ...text, hash: `sha256:${"0".repeat(64)}` }, review.binding, textRequest), /incomplete or inconsistent/);
  assert.throws(() => parseText({ ...text, text: text.text + "tamper" }, review.binding, textRequest), /incomplete or inconsistent/);
});
