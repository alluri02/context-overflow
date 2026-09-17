import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import type { AuditDashboardData } from "@context-overflow/observability/dashboard";
import { createWorkedExampleAudit, writeDemoAudit } from "@context-overflow/observability/demo";
import { assertCliFailure, executable, root, runCli, temporaryDirectory } from "./cli-helpers.ts";

function runIsolated(args: string[], localAppData: string) {
  const result = spawnSync(process.execPath, [executable, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 20_000,
    maxBuffer: 4 * 1024 * 1024,
    env: {
      ...process.env,
      LOCALAPPDATA: localAppData,
      CONTEXT_OVERFLOW_AUDIT_ROOT: "",
      CONTEXT_OVERFLOW_AUDIT_HOST: "",
    },
  });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  return result;
}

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

test("dashboard CLI uses configured telemetry by default and preserves explicit source overrides", async (context) => {
  const directory = await temporaryDirectory(context);
  const localAppData = await temporaryDirectory(context);
  await writeDemoAudit(directory, [createWorkedExampleAudit()]);
  const empty = runCli(["dashboard", "--audit-root", directory, "--json"]);
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(JSON.parse(empty.stdout).metrics.sessions, 0);
  const explicit = runCli(["dashboard", "--audit-root", directory, "--mode", "simulated-test", "--json"]);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.equal(JSON.parse(explicit.stdout).metrics.reducedTokens, 13_600);
  const setup = runIsolated(["telemetry", "setup", "--audit-root", directory, "--json"], localAppData);
  assert.equal(setup.status, 0, setup.stderr);
  const configured = runIsolated(["dashboard", "--mode", "simulated-test", "--json"], localAppData);
  assert.equal(configured.status, 0, configured.stderr);
  assert.equal(JSON.parse(configured.stdout).metrics.reducedTokens, 13_600);
  const missingConfig = runIsolated(["dashboard", "--json"], await temporaryDirectory(context));
  assert.equal(missingConfig.status, 1);
  assert.match(missingConfig.stderr, /telemetry setup/);
  assertCliFailure(["dashboard", "--demo", "--audit-root", directory], /either --demo or --audit-root/);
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
