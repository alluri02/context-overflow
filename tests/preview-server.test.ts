import assert from "node:assert/strict";
import { request } from "node:http";
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import test from "node:test";
import type { TestContext } from "node:test";
import { prepareContext } from "@context-overflow/reducer";
import { inspectReceipt } from "@context-overflow/review";
import type { ReceiptSummary } from "@context-overflow/review";
import { startPreview } from "@context-overflow/preview";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryReviewStore } from "./review-helpers.ts";

interface Response { status: number; headers: IncomingHttpHeaders; bytes: Buffer }
function http(url: string, path: string, method = "GET", body?: string, headers: OutgoingHttpHeaders = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const outgoing = request({ hostname: "127.0.0.1", port: parsed.port, path, method,
      headers: Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined)),
    }, (incoming) => {
      const parts: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => parts.push(chunk));
      incoming.once("error", reject);
      incoming.once("end", () => resolve({ status: incoming.statusCode ?? 0, headers: incoming.headers, bytes: Buffer.concat(parts) }));
    });
    outgoing.once("error", reject);
    outgoing.setTimeout(15_000, () => outgoing.destroy(new Error("Synthetic HTTP request timed out.")));
    outgoing.end(body);
  });
}

async function setup(context: TestContext, content = "ERROR synthetic repeat\n".repeat(80)) {
  const store = new MemoryReviewStore();
  const preparation = await prepareContext(intakeOf([{ id: "source", content }], "diagnose"), store, { neighborLines: 0 });
  const errors: string[] = [];
  const preview = await startPreview({ store, caseHandle: preparation.caseHandle, onError: (code) => errors.push(code) });
  context.after(preview.close);
  const bootstrap = await http(preview.url, "/api/bootstrap");
  assert.equal(bootstrap.status, 200);
  const csrf: string = JSON.parse(bootstrap.bytes.toString()).csrfToken;
  const headers = { Origin: preview.url, "Content-Type": "application/json", "X-Context-Overflow-CSRF": csrf };
  const post = (path: string, value: unknown, custom: OutgoingHttpHeaders = {}) => http(preview.url, path, "POST", JSON.stringify(value), { ...headers, ...custom });
  const receiptResponse = await post("/api/receipt", {});
  assert.equal(receiptResponse.status, 200);
  const receipt: ReceiptSummary = JSON.parse(receiptResponse.bytes.toString());
  return { ...preview, store, preparation, receipt, post, csrf, headers, errors };
}

test("local server serves only self-contained assets and read-only receipt access never resets approval", async (context) => {
  const fixture = await setup(context);
  const page = await http(fixture.url, "/");
  assert.equal(page.status, 200);
  assert.equal(page.headers["cache-control"], "no-store");
  assert.equal(page.headers["referrer-policy"], "no-referrer");
  assert.match(String(page.headers["content-security-policy"]), /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(page.headers["access-control-allow-origin"], undefined);
  assert.equal(page.bytes.includes("ERROR synthetic"), false);
  const approvedResponse = await fixture.post("/api/decision", { binding: fixture.receipt.binding, choice: "approve" });
  assert.equal(approvedResponse.status, 200);
  const approved: ReceiptSummary = JSON.parse(approvedResponse.bytes.toString());
  assert.equal(approved.status, "approved");
  const before = fixture.store.snapshotJournals();
  await http(fixture.url, "/");
  await http(fixture.url, "/api/bootstrap");
  const reread = await fixture.post("/api/receipt", {});
  assert.deepEqual(JSON.parse(reread.bytes.toString()), approved);
  assert.deepEqual(fixture.store.snapshotJournals(), before);
  for (const path of ["/api/decision", "/api/restore", "/api/reopen", "/api/reprepare", "/api/receipt?case=anything"]) {
    const response = await http(fixture.url, path);
    assert.equal(response.status, 404);
  }
  assert.deepEqual(fixture.store.snapshotJournals(), before);
});

test("preview API retrieves/restores an exact omitted occurrence into a new validated package and rejects stale controls", async (context) => {
  const fixture = await setup(context);
  const transformation = fixture.preparation.document.context.transformations[0];
  assert.ok(transformation);
  const inspected = await fixture.post("/api/text", {
    binding: fixture.receipt.binding, request: { view: "omission", transformationId: transformation.id, offset: 0, limit: 16_384 },
  });
  assert.equal(inspected.status, 200);
  const raw = await fixture.post("/api/retrieve", {
    binding: fixture.receipt.binding, target: { kind: "omission", transformationId: transformation.id },
  });
  assert.equal(raw.status, 200);
  assert.match(String(raw.headers["content-disposition"]), /attachment/);
  assert.deepEqual(raw.bytes, Buffer.from(JSON.parse(inspected.bytes.toString()).text));
  const restoredResponse = await fixture.post("/api/restore", { binding: fixture.receipt.binding, transformationId: transformation.id });
  assert.equal(restoredResponse.status, 200);
  const restored: ReceiptSummary = JSON.parse(restoredResponse.bytes.toString());
  assert.notEqual(restored.binding.caseHandle, fixture.receipt.binding.caseHandle);
  assert.equal(restored.status, "pending");
  assert.equal(restored.counts.restorations, 1);
  assert.equal(restored.counts.transformations, 0);
  const stale = await fixture.post("/api/decision", { binding: fixture.receipt.binding, choice: "approve" });
  assert.equal(stale.status, 409);
  const approvedResponse = await fixture.post("/api/decision", { binding: restored.binding, choice: "approve" });
  assert.equal(approvedResponse.status, 200);
  const approved: ReceiptSummary = JSON.parse(approvedResponse.bytes.toString());
  const rejected = await fixture.post("/api/decision", { binding: approved.binding, choice: "reject" });
  assert.equal(rejected.status, 200);
  const rejectedReceipt: ReceiptSummary = JSON.parse(rejected.bytes.toString());
  assert.equal(rejectedReceipt.status, "rejected");
  assert.equal(rejectedReceipt.decision, null);
  const reprepare = await fixture.post("/api/reprepare", { binding: rejectedReceipt.binding });
  assert.equal(reprepare.status, 200);
  const fresh: ReceiptSummary = JSON.parse(reprepare.bytes.toString());
  assert.equal(fresh.status, "pending");
  assert.equal(fresh.binding.payloadDigest, restored.binding.payloadDigest);
  assert.notEqual(fresh.binding.generation, restored.binding.generation);
  assert.equal((await fixture.post("/api/invoke-agent", {})).status, 404);
});

test("Host/Origin/CSRF/DNS-rebinding and cross-site protections fail before any store mutation or content access", async (context) => {
  const fixture = await setup(context);
  const before = fixture.store.snapshotJournals();
  const body = { binding: fixture.receipt.binding, choice: "approve" };
  for (const headers of [
    { Host: "evil.invalid" },
    { Host: `localhost:${new URL(fixture.url).port}` },
    { Origin: "https://evil.invalid" },
    { Origin: "null" },
    { Origin: undefined },
    { "X-Context-Overflow-CSRF": "wrong" },
    { "X-Context-Overflow-CSRF": "\u00e9".repeat(43) },
    { "X-Context-Overflow-CSRF": undefined },
    { "Sec-Fetch-Site": "cross-site" },
    { Forwarded: "host=evil.invalid" },
    { "X-Forwarded-Host": "127.0.0.1" },
  ]) {
    const response = await fixture.post("/api/decision", body, headers);
    assert.equal(response.status, 403, JSON.stringify(headers));
    assert.equal(response.headers["access-control-allow-origin"], undefined);
  }
  assert.equal((await http(fixture.url, "/api/bootstrap", "GET", undefined, { "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await http(fixture.url, "/", "GET", undefined, { Host: "evil.invalid" })).status, 403);
  assert.deepEqual(fixture.store.snapshotJournals(), before);
});

test("strict bounded canonical JSON, unsupported methods, traversal and filesystem selectors cannot change the selected case", async (context) => {
  const fixture = await setup(context);
  const before = fixture.store.snapshotJournals();
  for (const path of ["/../package-lock.json", "/%2e%2e/package-lock.json", "/assets/..%5cpackage-lock.json", "/api/receipt?store=C%3A%5Coutside"]) {
    assert.equal((await http(fixture.url, path)).status, 404);
  }
  for (const input of [{ store: "../outside" }, { caseHandle: fixture.preparation.caseHandle }, { approved: true }]) {
    assert.equal((await fixture.post("/api/receipt", input)).status, 400);
  }
  for (const malformed of ["{", '{"binding":{},"binding":{}}', "{ }", "\ufeff{}"]) {
    assert.equal((await http(fixture.url, "/api/receipt", "POST", malformed, fixture.headers)).status, 400);
  }
  assert.equal((await http(fixture.url, "/api/receipt", "POST", "x".repeat(8_193), { ...fixture.headers, "Content-Length": "8193" })).status, 413);
  assert.equal((await http(fixture.url, "/api/receipt", "POST", "x".repeat(8_193), { ...fixture.headers, "Transfer-Encoding": "chunked" })).status, 413);
  assert.equal((await http(fixture.url, "/api/receipt", "POST", "{}", { ...fixture.headers, "Content-Type": "text/plain" })).status, 415);
  assert.equal((await http(fixture.url, "/api/receipt", "OPTIONS")).status, 405);
  assert.equal((await fixture.post("/api/page", { binding: fixture.receipt.binding, request: { section: "evidence", offset: 0, limit: 65_536 } })).status, 400);
  assert.equal((await fixture.post("/api/retrieve", { binding: fixture.receipt.binding, target: { kind: "handle", handle: "../outside" } })).status, 400);
  assert.deepEqual(fixture.store.snapshotJournals(), before);
});

test("unsafe readiness and tampered packages are rejected authoritatively without leaking source contents in errors/logs", async (context) => {
  const secret = "<script>alert('synthetic')</script> synthetic_token=NOT_A_REAL_SECRET";
  const fixture = await setup(context, `INFO overall result: passed\nERROR ${secret}\nINFO overall result: failed\n`);
  assert.equal(fixture.receipt.readiness.status, "blocked");
  const rejected = await fixture.post("/api/decision", { binding: fixture.receipt.binding, choice: "approve" });
  assert.equal(rejected.status, 422);
  assert.equal(rejected.bytes.includes(secret), false);
  assert.equal((await fixture.post("/api/reopen", {})).status, 200);
  const document = structuredClone(fixture.preparation.document);
  document.context.readiness = { status: "ready" };
  fixture.store.packages.set(fixture.preparation.caseHandle, Buffer.from(JSON.stringify(document)));
  const before = fixture.store.snapshotJournals();
  const invalid = await fixture.post("/api/receipt", {});
  assert.equal(invalid.status, 422);
  assert.equal(invalid.bytes.includes(secret), false);
  assert.equal(fixture.errors.join(" ").includes(secret), false);
  assert.deepEqual(fixture.store.snapshotJournals(), before);
});

test("new preview process capabilities and explicit reopen invalidate prior decisions but not through implicit browser refresh", async (context) => {
  const store = new MemoryReviewStore();
  const preparation = await prepareContext(intakeOf([{ id: "x", content: "ERROR synthetic\n" }], "diagnose"), store);
  const first = await startPreview({ store, caseHandle: preparation.caseHandle });
  const bootstrap = await http(first.url, "/api/bootstrap");
  const token: string = JSON.parse(bootstrap.bytes.toString()).csrfToken;
  const original = await inspectReceipt(store, preparation.caseHandle);
  await first.close();
  const second = await startPreview({ store, caseHandle: preparation.caseHandle });
  context.after(second.close);
  const fresh = await inspectReceipt(store, preparation.caseHandle);
  assert.notEqual(fresh.binding.generation, original.binding.generation);
  const stale = await http(second.url, "/api/decision", "POST", JSON.stringify({ binding: fresh.binding, choice: "approve" }), {
    Origin: second.url, "Content-Type": "application/json", "X-Context-Overflow-CSRF": token,
  });
  assert.equal(stale.status, 403);
});
