import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";
import {
  EvidenceCoverageV2AdapterError,
  decideEvidenceCoverageV2,
  evidenceIdFor,
  hashText,
  rohitEvidenceCoverageV2OptimizerAdapter,
} from "@context-overflow/core";
import { prepareContext } from "@context-overflow/reducer";
import {
  addEvidenceReview,
  createReceiptSummary,
  createReceiptSummaryWithProvider,
  createStoredReceiptSummary,
  inspectReceipt,
  reprepareReview,
  restoreReview,
  startReview,
} from "@context-overflow/review";
import { recordUserDecision } from "@context-overflow/review/interactive";
import { ReviewStateSchema } from "../packages/review/src/contracts.ts";
import type {
  EvidenceCoverageV2Provider,
  ValidatedReview,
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

async function reviewFor(
  content = "ERROR synthetic failure\n".repeat(50),
  intent: "diagnose" | "implement" = "diagnose",
) {
  const store = new MemoryReviewStore();
  const preparation = await prepareContext(
    intakeOf([{ id: "source", content }], intent),
    store,
    { neighborLines: 0 },
  );
  const review = await startReview(store, preparation.caseHandle);
  return { store, preparation, review };
}

function providerFor(review: ValidatedReview): EvidenceCoverageV2Provider {
  const value = coverageAssessmentForReview(review);
  return async (_context, signal) => {
    signal.throwIfAborted();
    return { value };
  };
}

test("one prepared identity has a stable stored report and receipt reads never rerun the provider", async () => {
  const { store, preparation, review } = await reviewFor();
  let calls = 0;
  const provider: EvidenceCoverageV2Provider = async (providerContext, signal) => {
    calls += 1;
    signal.throwIfAborted();
    return { value: coverageAssessmentForContext(providerContext) };
  };
  const computed = await createReceiptSummaryWithProvider(store, review, provider);
  assert.equal(computed.evidenceCoverageV2.status, "available");
  assert.equal(calls, 1);
  const first = await inspectReceipt(store, preparation.caseHandle);
  const second = await inspectReceipt(store, preparation.caseHandle);
  assert.equal(calls, 1);
  assert.deepEqual(first.evidenceCoverageV2, computed.evidenceCoverageV2);
  assert.deepEqual(second.evidenceCoverageV2, computed.evidenceCoverageV2);
  assert.ok(first.evidenceCoverageV2.status === "available");
  assert.equal(Object.isFrozen(first.evidenceCoverageV2), true);
  assert.equal(Object.isFrozen(first.evidenceCoverageV2.provenance), true);
  assert.equal(first.evidenceCoverageV2.reportDigest, second.evidenceCoverageV2.status === "available"
    ? second.evidenceCoverageV2.reportDigest : null);
});

test("reprepare, evidence addition, and restoration create identities unavailable until recomputed", async () => {
  {
    const { store, review } = await reviewFor();
    let calls = 0;
    const provider: EvidenceCoverageV2Provider = async (providerContext) => {
      calls += 1;
      return { value: coverageAssessmentForContext(providerContext) };
    };
    await createReceiptSummaryWithProvider(store, review, provider);
    const changed = await reprepareReview(store, review.binding.anchorCaseHandle, review.binding);
    const unavailable = await createStoredReceiptSummary(store, changed);
    assert.equal(unavailable.evidenceCoverageV2.status, "unavailable");
    assert.equal(unavailable.evidenceCoverageV2.reason, "optimizer-assessment-stale-identity");
    assert.equal(calls, 1);
    assert.equal((await createReceiptSummaryWithProvider(store, changed, provider))
      .evidenceCoverageV2.status, "available");
    assert.equal(calls, 2);
  }
  {
    const { store, review } = await reviewFor();
    await createReceiptSummaryWithProvider(store, review, providerFor(review));
    const changed = await addEvidenceReview(store, review.binding.anchorCaseHandle, review.binding, {
      id: "new-evidence",
      name: "new-evidence.log",
      content: "ERROR additional failure evidence\n",
    });
    assert.equal((await createStoredReceiptSummary(store, changed)).evidenceCoverageV2.status, "unavailable");
  }
  {
    const content = "\ufeffINFO synthetic startup\r\n"
      + "ERROR synthetic repeated \u{1f600}\0\r\n".repeat(50)
      + "WARN unique end\r";
    const { store, review } = await reviewFor(content);
    await createReceiptSummaryWithProvider(store, review, providerFor(review));
    const omission = review.preparation.document.mappings.find((mapping) => mapping.kind === "omitted");
    assert.ok(omission && omission.kind === "omitted");
    const changed = await restoreReview(
      store,
      review.binding.anchorCaseHandle,
      review.binding,
      omission.transformationId,
    );
    const unavailable = await createStoredReceiptSummary(store, changed);
    assert.equal(unavailable.evidenceCoverageV2.status, "unavailable");
    assert.equal(unavailable.evidenceCoverageV2.reason, "optimizer-assessment-missing");
  }
});

test("plugin exposes explicit compute while ordinary receipt reads reuse the result", async (context) => {
  let pluginCalls = 0;
  const plugin = await pluginFixture(context, false, undefined, async (providerContext) => {
    pluginCalls += 1;
    return { value: coverageAssessmentForContext(providerContext) };
  });
  const receipt = await plugin.prepare();
  assert.equal(receipt.evidenceCoverageV2.status, "unavailable");
  const pluginComputed = ReceiptSchema.parse(await plugin.runtime.call(
    "context_compute_evidence_coverage_v2",
    { anchor: receipt.binding.anchorCaseHandle, binding: receipt.binding },
    new AbortController().signal,
  ));
  assert.equal(
    pluginComputed.evidenceCoverageV2.status,
    "available",
    JSON.stringify({ coverage: pluginComputed.evidenceCoverageV2, errors: plugin.errors }),
  );
  assert.equal(pluginCalls, 1);
  const pluginRead = ReceiptSchema.parse(await plugin.runtime.call(
    "context_receipt",
    { anchor: receipt.binding.anchorCaseHandle },
    new AbortController().signal,
  ));
  assert.deepEqual(pluginRead.evidenceCoverageV2, pluginComputed.evidenceCoverageV2);
  assert.equal(pluginCalls, 1);
});

test("preview exposes explicit compute while ordinary receipt reads reuse the result", async (context) => {
  try {
    await access("apps\\preview\\dist\\client\\index.html");
  } catch {
    context.skip("Approved React/Vite client assets are unavailable in the offline dependency mirror.");
    return;
  }
  const { store, preparation } = await reviewFor();
  let previewCalls = 0;
  const previewProvider: EvidenceCoverageV2Provider = async (providerContext) => {
    previewCalls += 1;
    return { value: coverageAssessmentForContext(providerContext) };
  };
  const previewErrors: string[] = [];
  const preview = await startPreview({
    store,
    caseHandle: preparation.caseHandle,
    evidenceCoverageV2Provider: previewProvider,
    onError: (code) => previewErrors.push(code),
  });
  context.after(preview.close);
  const bootstrap = await fetch(`${preview.url}/api/bootstrap`);
  const { csrfToken, evidenceCoverageV2ComputeEnabled }: {
    csrfToken: string;
    evidenceCoverageV2ComputeEnabled: boolean;
  } = await bootstrap.json();
  assert.equal(evidenceCoverageV2ComputeEnabled, true);
  const headers = {
    Origin: preview.url,
    "Content-Type": "application/json",
    "X-Context-Overflow-CSRF": csrfToken,
  };
  const before = parseSummary(await (await fetch(`${preview.url}/api/receipt`, {
    method: "POST",
    headers,
    body: "{}",
  })).json());
  assert.equal(before.evidenceCoverageV2.status, "unavailable");
  assert.equal(previewCalls, 0);
  const computed = parseSummary(await (await fetch(
    `${preview.url}/api/evidence-coverage-v2/compute`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ binding: before.binding }),
    },
  )).json());
  assert.equal(computed.evidenceCoverageV2.status, "available");
  assert.equal(previewCalls, 1);
  const read = parseSummary(await (await fetch(`${preview.url}/api/receipt`, {
    method: "POST",
    headers,
    body: "{}",
  })).json());
  assert.deepEqual(read.evidenceCoverageV2, computed.evidenceCoverageV2);
  assert.equal(previewCalls, 1);
  assert.deepEqual(previewErrors, []);
});

test("plugin and browser reject same-source forged occurrence ID, range, category, and hash", async () => {
  const { review } = await reviewFor();
  const raw = coverageAssessmentForReview(review);
  const available = createReceiptSummary(review, { value: raw });
  const projected = projectReceipt(available);
  assert.equal(available.evidenceCoverageV2.status, "available");
  const mutations = [
    (occurrence: typeof raw.provenance[number] & { kind: "visible-evidence" }) => {
      occurrence.occurrence.range.utf16 = { start: 1, end: 5 };
      occurrence.occurrence.range.utf8 = { start: 1, end: 5 };
      occurrence.occurrence.evidenceId = evidenceIdFor(
        occurrence.occurrence.sourceId,
        occurrence.occurrence.range,
        occurrence.occurrence.category,
      );
    },
    (occurrence: typeof raw.provenance[number] & { kind: "visible-evidence" }) => {
      occurrence.occurrence.category = "identifier";
      occurrence.occurrence.evidenceId = evidenceIdFor(
        occurrence.occurrence.sourceId,
        occurrence.occurrence.range,
        occurrence.occurrence.category,
      );
    },
    (occurrence: typeof raw.provenance[number] & { kind: "visible-evidence" }) => {
      occurrence.occurrence.hash = hashText("forged");
    },
  ];
  for (const mutate of mutations) {
    const forgedAssessment = structuredClone(raw);
    const occurrence = forgedAssessment.provenance.find((item) => item.kind === "visible-evidence");
    assert.ok(occurrence && occurrence.kind === "visible-evidence");
    mutate(occurrence);
    const forgedReport = decideEvidenceCoverageV2(forgedAssessment);
    assert.throws(() => ReceiptSchema.parse({
      ...projected,
      evidenceCoverageV2: forgedReport,
    }));
    assert.throws(() => parseSummary({
      ...available,
      evidenceCoverageV2: forgedReport,
    }), /incomplete or inconsistent/);
  }
});

test("schema-version-1 receipts and review state remain backward-readable without v2 fields", async () => {
  const { review } = await reviewFor();
  const current = createReceiptSummary(review);
  const oldReceipt = structuredClone(current) as unknown as Record<string, unknown>;
  delete oldReceipt.evidenceCoverageV2;
  delete oldReceipt.evidenceCitations;
  const browser = parseSummary(JSON.parse(JSON.stringify(oldReceipt)));
  assert.equal(browser.evidenceCoverageV2.status, "unavailable");
  assert.equal(browser.evidenceCitations.length, 0);
  const plugin = ReceiptSchema.parse(JSON.parse(JSON.stringify({
    ...projectReceipt(current),
    evidenceCoverageV2: undefined,
    evidenceCitations: undefined,
  })));
  assert.equal(plugin.evidenceCoverageV2.status, "unavailable");
  assert.equal(plugin.evidenceCitations.length, 0);
  assert.equal(ReviewStateSchema.parse(review.state).schemaVersion, 1);
});

test("provider diagnostics distinguish every bounded failure category, timeout, and cancellation", async () => {
  let timeoutSignalAborted = false;
  const cases: Array<{
    reason:
      | "optimizer-assessment-missing"
      | "optimizer-assessment-stale-identity"
      | "optimizer-assessment-malformed"
      | "optimizer-citation-unknown"
      | "optimizer-adapter-unsupported"
      | "optimizer-execution-failed"
      | "optimizer-timeout"
      | "optimizer-cancelled";
    provider?: EvidenceCoverageV2Provider;
    timeoutMs?: number;
  }> = [
    { reason: "optimizer-assessment-missing" },
    {
      reason: "optimizer-assessment-stale-identity",
      provider: async (providerContext) => ({
        value: {
          ...coverageAssessmentForContext(providerContext),
          identity: {
            ...providerContext.identity,
            payloadDigest: `sha256:${"9".repeat(64)}`,
          },
        },
      }),
    },
    { reason: "optimizer-assessment-malformed", provider: async () => ({ value: null }) },
    {
      reason: "optimizer-citation-unknown",
      provider: async (providerContext) => {
        const value = coverageAssessmentForContext(providerContext);
        const evidence = value.provenance.find((item) => item.kind === "visible-evidence");
        assert.ok(evidence && evidence.kind === "visible-evidence");
        evidence.occurrence.hash = hashText("unknown citation");
        return { value };
      },
    },
    {
      reason: "optimizer-adapter-unsupported",
      provider: async (providerContext) => {
        const value = coverageAssessmentForContext(providerContext);
        return {
          value: {
            method: "rohit-evidence-coverage",
            schema_version: 99,
            workflow: value.workflow,
            binding: value.identity,
            integrity: value.integrity,
            verified_provenance: value.provenance,
            verified_facts: value.facts,
          },
          adapter: rohitEvidenceCoverageV2OptimizerAdapter,
          assessedIdentity: providerContext.identity,
        };
      },
    },
    {
      reason: "optimizer-execution-failed",
      provider: async () => { throw new Error("synthetic provider failure"); },
    },
    {
      reason: "optimizer-timeout",
      provider: async (_providerContext, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          timeoutSignalAborted = signal.aborted;
          reject(signal.reason);
        }, { once: true });
      }),
      timeoutMs: 5,
    },
    {
      reason: "optimizer-cancelled",
      provider: async () => { throw new DOMException("cancelled", "AbortError"); },
    },
  ];
  for (const candidate of cases) {
    const { store, review } = await reviewFor();
    const diagnostics: string[] = [];
    const receipt = await createReceiptSummaryWithProvider(
      store,
      review,
      candidate.provider,
      {
        ...(candidate.timeoutMs === undefined ? {} : { timeoutMs: candidate.timeoutMs }),
        onDiagnostic: (code) => { diagnostics.push(code); },
      },
    );
    assert.deepEqual(receipt.evidenceCoverageV2, {
      method: "evidence-coverage-v2",
      schemaVersion: 2,
      status: "unavailable",
      reason: candidate.reason,
      authority: receipt.evidenceCoverageV2.authority,
    });
    assert.deepEqual(diagnostics, [candidate.reason]);
    assert.deepEqual(
      (await createStoredReceiptSummary(store, review)).evidenceCoverageV2,
      receipt.evidenceCoverageV2,
    );
  }
  assert.equal(timeoutSignalAborted, true);
});

test("shadow provider failure cannot obscure or block a v1 decision", async () => {
  const { store, preparation, review } = await reviewFor();
  let calls = 0;
  const computed = await createReceiptSummaryWithProvider(
    store,
    review,
    async () => {
      calls += 1;
      throw new Error("synthetic failure");
    },
  );
  assert.equal(computed.evidenceCoverageV2.status, "unavailable");
  assert.equal(computed.evidenceCoverageV2.reason, "optimizer-execution-failed");
  assert.equal(calls, 1);
  const decidedReview = await recordUserDecision(
    store,
    preparation.caseHandle,
    computed.binding,
    "approve",
  );
  const decided = await createStoredReceiptSummary(store, decidedReview);
  assert.equal(decided.status, "approved");
  assert.equal(calls, 1);
  assert.deepEqual(decided.evidenceCoverageV2, computed.evidenceCoverageV2);
  assert.equal((await inspectReceipt(store, preparation.caseHandle)).status, "approved");
});

test("provider-backed computation rejects a review changed while the provider is running", async () => {
  const { store, preparation, review } = await reviewFor();
  await assert.rejects(
    () => createReceiptSummaryWithProvider(store, review, async () => {
      await startReview(store, preparation.caseHandle);
      return { value: coverageAssessmentForReview(review) };
    }),
    /review.*changed|stale/i,
  );
});

test("adapter error type remains structured for direct callers", () => {
  assert.equal(new EvidenceCoverageV2AdapterError(
    "invalid-assessment",
    "synthetic",
  ).code, "invalid-assessment");
});
