import assert from "node:assert/strict";
import test from "node:test";
import { EvidenceCoverageV2AdapterError } from "@context-overflow/core/evidence-coverage-v2";
import { prepareContext } from "@context-overflow/reducer";
import {
  addEvidenceReview,
  createReceiptSummary,
  createReceiptSummaryWithProvider,
  formatReceipt,
  inspectReceipt,
  reprepareReview,
  restoreReview,
  startReview,
} from "@context-overflow/review";
import { startPreview } from "@context-overflow/preview";
import { ReceiptSchema, projectReceipt } from "../apps/plugin/dist/contracts.js";
import { parseSummary } from "../apps/preview/src/ui/api.ts";
import {
  coverageAssessmentForContext,
  coverageAssessmentForReview,
} from "./evidence-coverage-v2-helpers.ts";
import { intakeOf } from "./evidence-helpers.ts";
import { pluginFixture } from "./plugin-helpers.ts";
import { MemoryReviewStore } from "./review-helpers.ts";

async function reviewFor(content = "ERROR synthetic failure\n".repeat(50)) {
  const store = new MemoryReviewStore();
  const preparation = await prepareContext(
    intakeOf([{ id: "source", content }], "diagnose"),
    store,
    { neighborLines: 0 },
  );
  const review = await startReview(store, preparation.caseHandle);
  return { store, preparation, review };
}

test("review, browser, CLI, and plugin projections show available or explicit unavailable v2", async () => {
  const { review } = await reviewFor();
  const unavailable = createReceiptSummary(review);
  assert.equal(unavailable.evidenceCoverageV2.status, "unavailable");
  assert.match(formatReceipt(unavailable), /Evidence coverage v2: unavailable/);

  const available = createReceiptSummary(review, { value: coverageAssessmentForReview(review) });
  assert.equal(available.evidenceCoverageV2.status, "available");
  assert.equal(available.evidenceCoverageV2.coverage, 100);
  assert.match(formatReceipt(available), /Shadow recommendation only/);
  assert.deepEqual(parseSummary(JSON.parse(JSON.stringify(available))), available);
  const projected = projectReceipt(available);
  assert.deepEqual(ReceiptSchema.parse(JSON.parse(JSON.stringify(projected))), projected);

  if (available.evidenceCoverageV2.status !== "available") {
    assert.fail("Expected an available v2 projection.");
  }
  assert.throws(() => parseSummary({
    ...available,
    evidenceCoverageV2: { ...available.evidenceCoverageV2, coverage: 99 },
  }), /incomplete or inconsistent/);
  assert.throws(() => ReceiptSchema.parse({
    ...projected,
    evidenceCoverageV2: { ...available.evidenceCoverageV2, shadowAction: "block" },
  }));
  const forgedIdentity = structuredClone(projected);
  if (forgedIdentity.evidenceCoverageV2.status !== "available") {
    assert.fail("Expected an available plugin projection.");
  }
  forgedIdentity.evidenceCoverageV2.identity.payloadDigest = `sha256:${"0".repeat(64)}`;
  assert.throws(() => ReceiptSchema.parse(forgedIdentity));
  const forgedCitation = structuredClone(projected);
  if (forgedCitation.evidenceCoverageV2.status !== "available") {
    assert.fail("Expected an available plugin projection.");
  }
  forgedCitation.evidenceCoverageV2.parameters[0]!.supportingEvidenceIds = [
    "evidence:foreign:0:5:error-message",
  ];
  assert.throws(() => ReceiptSchema.parse(forgedCitation));
  assert.throws(() => parseSummary({
    ...available,
    evidenceCoverageV2: forgedCitation.evidenceCoverageV2,
  }), /incomplete or inconsistent/);
});

test("reprepare, evidence addition, and restoration reject stale assessments until recomputed", async () => {
  {
    const { store, preparation, review } = await reviewFor();
    const stale = coverageAssessmentForReview(review);
    const changed = await reprepareReview(store, preparation.caseHandle, review.binding);
    assert.equal(changed.binding.packageDigest, review.binding.packageDigest);
    assert.notEqual(changed.binding.casePreparation.digest, review.binding.casePreparation.digest);
    assert.throws(
      () => createReceiptSummary(changed, { value: stale }),
      (error) => error instanceof EvidenceCoverageV2AdapterError && error.code === "identity-mismatch",
    );
    assert.equal(createReceiptSummary(changed).evidenceCoverageV2.status, "unavailable");
  }
  {
    const { store, preparation, review } = await reviewFor();
    const stale = coverageAssessmentForReview(review);
    const changed = await addEvidenceReview(store, preparation.caseHandle, review.binding, {
      id: "new-evidence",
      name: "new-evidence.log",
      content: "ERROR additional failure evidence\n",
    });
    assert.throws(
      () => createReceiptSummary(changed, { value: stale }),
      (error) => error instanceof EvidenceCoverageV2AdapterError && error.code === "identity-mismatch",
    );
  }
  {
    const content = "\ufeffINFO synthetic startup\r\n"
      + "ERROR synthetic repeated \u{1f600}\0\r\n".repeat(50)
      + "WARN unique end\r";
    const { store, preparation, review } = await reviewFor(content);
    const omission = review.preparation.document.mappings.find((mapping) => mapping.kind === "omitted");
    assert.ok(omission && omission.kind === "omitted");
    const stale = coverageAssessmentForReview(review);
    const changed = await restoreReview(
      store,
      preparation.caseHandle,
      review.binding,
      omission.transformationId,
    );
    assert.throws(
      () => createReceiptSummary(changed, { value: stale }),
      (error) => error instanceof EvidenceCoverageV2AdapterError && error.code === "identity-mismatch",
    );
  }
});

test("preview and plugin invoke the in-process provider for each current validated receipt", async (context) => {
  const { store, preparation } = await reviewFor();
  const provider = async (providerContext: Parameters<typeof coverageAssessmentForContext>[0]) => ({
    value: coverageAssessmentForContext(providerContext),
  });
  const preview = await startPreview({
    store,
    caseHandle: preparation.caseHandle,
    evidenceCoverageV2Provider: provider,
  });
  context.after(preview.close);
  const bootstrap = await fetch(`${preview.url}/api/bootstrap`);
  const { csrfToken }: { csrfToken: string } = await bootstrap.json();
  const response = await fetch(`${preview.url}/api/receipt`, {
    method: "POST",
    headers: {
      Origin: preview.url,
      "Content-Type": "application/json",
      "X-Context-Overflow-CSRF": csrfToken,
    },
    body: "{}",
  });
  assert.equal(response.status, 200);
  const summary = parseSummary(await response.json());
  assert.equal(summary.evidenceCoverageV2.status, "available");

  const plugin = await pluginFixture(context, false, undefined, provider);
  const receipt = await plugin.prepare();
  assert.equal(receipt.evidenceCoverageV2.status, "available");
});

test("provider-backed receipt generation rejects a review changed while assessment is running", async () => {
  const { store, preparation, review } = await reviewFor();
  const value = coverageAssessmentForReview(review);
  await assert.rejects(
    () => createReceiptSummaryWithProvider(store, review, async () => {
      await startReview(store, preparation.caseHandle);
      return { value };
    }),
    /review.*changed|stale/i,
  );
});

test("invalid shadow assessment cannot obscure or block a v1 decision", async (context) => {
  const { store, preparation } = await reviewFor();
  let invalid = false;
  const preview = await startPreview({
    store,
    caseHandle: preparation.caseHandle,
    evidenceCoverageV2Provider: (providerContext) => ({
      value: invalid ? null : coverageAssessmentForContext(providerContext),
    }),
  });
  context.after(preview.close);
  const bootstrap = await fetch(`${preview.url}/api/bootstrap`);
  const { csrfToken }: { csrfToken: string } = await bootstrap.json();
  const headers = {
    Origin: preview.url,
    "Content-Type": "application/json",
    "X-Context-Overflow-CSRF": csrfToken,
  };
  const receiptResponse = await fetch(`${preview.url}/api/receipt`, {
    method: "POST",
    headers,
    body: "{}",
  });
  const receipt = parseSummary(await receiptResponse.json());
  invalid = true;
  const decisionResponse = await fetch(`${preview.url}/api/decision`, {
    method: "POST",
    headers,
    body: JSON.stringify({ binding: receipt.binding, choice: "approve" }),
  });
  assert.equal(decisionResponse.status, 200);
  const decided = parseSummary(await decisionResponse.json());
  assert.equal(decided.status, "approved");
  assert.deepEqual(decided.evidenceCoverageV2, {
    method: "evidence-coverage-v2",
    schemaVersion: 2,
    status: "unavailable",
    reason: "optimizer-assessment-invalid",
    authority: decided.evidenceCoverageV2.authority,
  });
  assert.equal((await inspectReceipt(store, preparation.caseHandle)).status, "approved");
});
