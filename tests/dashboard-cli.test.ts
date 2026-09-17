import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import type { AuditDashboardData } from "@context-overflow/observability/dashboard";
import { createWorkedExampleAudit, writeDemoAudit } from "@context-overflow/observability/demo";
import { assertCliFailure, root, runCli, temporaryDirectory } from "./cli-helpers.ts";

test("dashboard CLI reads seeded files as simulated data and never starts inference", () => {
  const result = runCli(["dashboard", "--demo", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const report: AuditDashboardData = JSON.parse(result.stdout);
  assert.equal(report.metrics.sessions, 15);
  assert.equal(report.filters.mode, "simulated-test");
  assert.ok(report.metrics.reducedTokens > 0);
  assert.equal(report.counting.method, "estimate");
  assert.equal(report.counting.basis, "context-assessment-v1");
  assert.ok(report.assessment.workflows > 0);
  assert.ok(report.sessions.every((session) => session.runMode === "simulated-test"));
});

test("dashboard CLI accepts the agreed audit root with explicit mode, and rejects ambiguous or inferred sources", async (context) => {
  const directory = await temporaryDirectory(context);
  await writeDemoAudit(directory, [createWorkedExampleAudit()]);
  const empty = runCli(["dashboard", "--audit-root", directory, "--json"]);
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(JSON.parse(empty.stdout).metrics.sessions, 0);
  const explicit = runCli(["dashboard", "--audit-root", directory, "--mode", "simulated-test", "--json"]);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.equal(JSON.parse(explicit.stdout).metrics.reducedTokens, 13_600);
  assertCliFailure(["dashboard"], /Select exactly one source/);
  assertCliFailure(["dashboard", "--demo", "--audit-root", directory], /Select exactly one source/);
  assertCliFailure(["dashboard", "--audit-root", "."], /absolute local path/);
  assertCliFailure(["dashboard", "--demo", "--port", "70000"], /65535/);
  assertCliFailure(["dashboard", "--demo", "--json", "--port", "0"], /not a listening server/);
  assertCliFailure(["dashboard", "--demo", "--mode", "production"], /Select interactive/);
});

test("portable plugin bundle includes the dashboard reader, UI, and explicit demo dataset", () => {
  const executable = join(root, "dist", "context-overflow", "runtime", "cli.mjs");
  const result = spawnSync(process.execPath, [executable, "dashboard", "--demo", "--json"], {
    cwd: root, encoding: "utf8", timeout: 20_000, maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  const report: AuditDashboardData = JSON.parse(result.stdout);
  assert.equal(report.metrics.sessions, 15);
  assert.equal(report.filters.mode, "simulated-test");
});
