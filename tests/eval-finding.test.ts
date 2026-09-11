import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { comparePreparedCase, formatFinding, PreparedCaseFindingSchema, runEvaluation } from "@context-overflow/eval";
import type { PairedEvaluationReport } from "@context-overflow/eval";

async function directory(context: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "context-finding-"));
  context.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function offlineReport(context: TestContext): Promise<PairedEvaluationReport> {
  const path = await directory(context);
  const { artifacts } = await runEvaluation({ fixtureIds: ["unit-mismatch", "build-module"] }, path);
  return JSON.parse(await readFile(artifacts.json, "utf8"));
}

test("a finding is never produced from offline reports", async (context) => {
  const left = await offlineReport(context);
  const right = await offlineReport(context);
  const finding = comparePreparedCase([left, right]);
  assert.equal(finding.status, "unavailable");
  assert.match(finding.reason, /live measured runs/);
  assert.equal(finding.matchedWithPreparedCase, 0);
  assert.equal(finding.comparableFixtures, 0);
  assert.deepEqual(PreparedCaseFindingSchema.parse(finding), finding);
});

test("a finding needs at least two comparable reports", async (context) => {
  const report = await offlineReport(context);
  assert.match(comparePreparedCase([report]).reason, /at least two reports/);
  assert.equal(comparePreparedCase([]).reference, null);
});

test("a report cannot be edited into a live one to manufacture a finding", async (context) => {
  const report = await offlineReport(context);
  const forged = { ...report, mode: "live", scope: { ...report.scope, model: "model-a", executionKind: "copilot-live" } };
  assert.throws(() => comparePreparedCase([forged, forged]), /complete paired evaluation report/);
});

test("an unavailable finding is rendered without asserting any comparison", async (context) => {
  const report = await offlineReport(context);
  const rendered = formatFinding(comparePreparedCase([report]));
  assert.match(rendered, /No prepared-case finding is available/);
  assert.match(rendered, /never a recommendation|does not recommend, rank or switch models/);
  assert.ok(!rendered.includes("matched"), "an unavailable finding must not state a match count");
});

test("a non-report input is rejected rather than treated as an empty comparison", async () => {
  assert.throws(() => comparePreparedCase([{ kind: "not-a-report" }, { kind: "also-not" }]), /complete paired evaluation report/);
});
