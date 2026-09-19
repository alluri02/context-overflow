import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { startAuditDashboard } from "@context-overflow/dashboard";
import { createWorkedExampleAudit, writeDemoAudit } from "@context-overflow/observability/demo";
import type { AuditDashboardData, AuditSessionDetail } from "@context-overflow/observability/dashboard";
import { temporaryDirectory } from "./cli-helpers.ts";

async function setup(context: TestContext, empty = false) {
  const root = await temporaryDirectory(context);
  const fixture = createWorkedExampleAudit();
  if (!empty) await writeDemoAudit(root, [fixture]);
  const errors: string[] = [];
  const server = await startAuditDashboard({ auditRoot: root, defaultMode: "simulated-test", onError: (code) => errors.push(code) });
  context.after(server.close);
  const entry = new URL(server.url);
  const token = new URLSearchParams(entry.hash.slice(1)).get("token");
  assert.ok(token);
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(new URL(path, entry), { headers: { "x-context-overflow-audit": token, ...headers }, signal: AbortSignal.timeout(10_000) });
  return { ...server, root, entry, token, fixture, errors, get };
}

test("dashboard serves self-contained assets and capability-protected metrics derived from session files", async (context) => {
  const fixture = await setup(context);
  const html = await fetch(fixture.entry.origin);
  const body = await html.text();
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("cache-control"), "no-store");
  assert.equal(html.headers.get("referrer-policy"), "no-referrer");
  assert.match(html.headers.get("content-security-policy") ?? "", /script-src 'self'.*frame-ancestors 'none'/);
  assert.ok(body.includes("simulated-test"));
  assert.ok(!body.includes("__AUDIT_MODE__"));
  assert.ok(!body.includes(fixture.token));
  const script = /src="([^"]+\.js)"/.exec(body)?.[1];
  assert.ok(script);
  assert.equal((await fetch(new URL(script, fixture.entry))).status, 200);
  const response = await fixture.get("/api/audit/metrics");
  assert.equal(response.status, 200);
  const data = await response.json() as AuditDashboardData;
  assert.equal(data.filters.mode, "simulated-test");
  assert.equal(data.metrics.reducedTokens, 13_600);
  assert.equal(data.metrics.acceptances, 3);
  assert.equal(data.counting.method, "estimate");
  assert.equal(data.counting.basis, "context-assessment-v1");
  assert.equal(data.assessment.workflows, 3);
  assert.ok(data.modelSelection.assessments > 0);
  assert.ok(data.modelSelection.recommendations > 0);
  assert.equal(data.source.readOnly, true);
  assert.deepEqual(fixture.errors, []);
});

test("dashboard denies missing capabilities, cross-origin requests, duplicate selectors, and all mutations", async (context) => {
  const fixture = await setup(context);
  assert.equal((await fetch(new URL("/api/audit/metrics", fixture.entry))).status, 403);
  assert.equal((await fixture.get("/api/audit/metrics", { "x-context-overflow-audit": "wrong" })).status, 403);
  assert.equal((await fixture.get("/api/audit/metrics", { Origin: "https://untrusted.example" })).status, 403);
  assert.equal((await fixture.get("/api/audit/metrics", { "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await fixture.get("/api/audit/metrics", { Forwarded: "host=untrusted.example" })).status, 403);
  assert.equal((await fixture.get("/api/audit/metrics?mode=interactive&mode=simulated-test")).status, 400);
  assert.equal((await fixture.get("/api/audit/metrics?audit-root=another-directory")).status, 400);
  assert.equal((await fixture.get("/api/audit/metrics?from=2026-02-31")).status, 400);
  assert.equal((await fixture.get("/api/audit/metrics?fromTime=08%3A30")).status, 400);
  assert.equal((await fixture.get("/api/audit/metrics?from=2026-09-16&fromTime=25%3A00")).status, 400);
  assert.equal((await fixture.get("/api/audit/metrics?from=2026-09-16&fromTime=10%3A00&to=2026-09-16&toTime=09%3A00")).status, 400);
  const post = await fetch(new URL("/api/audit/metrics", fixture.entry), { method: "POST", headers: { "x-context-overflow-audit": fixture.token } });
  assert.equal(post.status, 405);
  for (const route of ["/api/decision", "/api/continue", "/api/restore", "/api/audit/delete"]) {
    assert.equal((await fixture.get(route)).status, 404);
  }
});

test("session detail and list pagination retain contribution records and exact context assessments", async (context) => {
  const fixture = await setup(context);
  const overview = await fixture.get("/api/audit/metrics");
  const data = await overview.json() as AuditDashboardData;
  const response = await fixture.get(`/api/audit/sessions/${fixture.fixture.manifest.auditSessionId}?offset=0&limit=3&asOf=${encodeURIComponent(data.asOf)}`);
  const detail = await response.json() as AuditSessionDetail;
  assert.equal(response.status, 200);
  assert.equal(detail.timeline.events.length, 3);
  assert.equal(detail.timeline.nextOffset, 3);
  assert.equal(detail.preparations.filter((preparation) => preparation.contributesToSavings).length, 2);
  assert.equal(detail.offers.filter((offer) => offer.state === "accepted").length, 3);
  assert.ok(detail.preparations.every((preparation) => preparation.signals.length === 7));
  assert.ok(detail.preparations.every((preparation) => preparation.pipeline.assessmentDigest.length > 0));
  assert.ok(detail.modelSelections.length > 0);
  assert.ok(detail.modelSelections.every((selection) => selection.reasons.length > 0));
  const missing = detail.preparations.flatMap((preparation) => preparation.missingOrIncompleteEvidence);
  assert.ok(missing.length > 0);
  assert.ok(missing.every((finding) => finding.description.length > 0));
  assert.ok(missing.some((finding) => finding.suggestedNextEvidence.length > 0));
  const list = await fixture.get("/api/audit/sessions?limit=1");
  const page: { sessions: unknown[]; total: number; nextOffset: number | null } = await list.json();
  assert.equal(page.sessions.length, 1);
  assert.equal(page.total, 1);
  assert.equal(page.nextOffset, null);
  assert.equal((await fixture.get(`/api/audit/sessions/${fixture.fixture.manifest.auditSessionId}?limit=0`)).status, 400);
});

test("a selected real population stays empty instead of quietly using synthetic examples", async (context) => {
  const fixture = await setup(context);
  const response = await fixture.get("/api/audit/metrics?mode=interactive");
  const data = await response.json() as AuditDashboardData;
  assert.equal(response.status, 200);
  assert.equal(data.metrics.sessions, 0);
  assert.equal(data.metrics.acceptanceRate, null);
  assert.equal(data.metrics.reductionPercent, null);
  assert.equal(data.quality.status, "empty");
});

test("dashboard filters sessions by UTC start date and time", async (context) => {
  const fixture = await setup(context);
  const response = await fixture.get("/api/audit/metrics?mode=simulated-test&from=2026-09-16&fromTime=08%3A00&to=2026-09-16&toTime=08%3A01");
  const data = await response.json() as AuditDashboardData;
  assert.equal(response.status, 200);
  assert.equal(data.metrics.sessions, 1);
  assert.deepEqual(data.filters, {
    mode: "simulated-test",
    from: "2026-09-16",
    to: "2026-09-16",
    fromTime: "08:00",
    toTime: "08:01",
  });
});

test("an unavailable audit root returns an explicit error rather than zero activity", async (context) => {
  const fixture = await setup(context, true);
  const response = await fixture.get("/api/audit/metrics");
  const body: { error: { code: string; message: string } } = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error.code, "audit-unavailable");
  assert.ok(!body.error.message.includes(fixture.root));
  assert.ok(fixture.errors.includes("audit-unavailable"));
});

test("dashboard reads never change the source audit artifact", async (context) => {
  const fixture = await setup(context);
  const path = join(fixture.root, "sessions", `${fixture.fixture.manifest.auditSessionId}.session`, "events", `${fixture.fixture.producerId}.jsonl`);
  const before = await readFile(path);
  await fixture.get("/api/audit/metrics");
  await fixture.get(`/api/audit/sessions/${fixture.fixture.manifest.auditSessionId}`);
  await fixture.get("/api/audit/sessions");
  assert.deepEqual(await readFile(path), before);
});
