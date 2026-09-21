import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import type { TestContext } from "node:test";
import {
  localTelemetryPaths,
  readLocalTelemetryConfig,
  resolveAutomaticPasteTelemetryConfig,
} from "../apps/plugin/dist/telemetry-config.js";
import { executable, root, temporaryDirectory } from "./cli-helpers.ts";

function runTelemetry(args: string[], localAppData: string, command = executable) {
  const result = spawnSync(process.execPath, [command, "telemetry", ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000,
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

test("telemetry setup creates a private local config and default audit root", async (context: TestContext) => {
  const localAppData = await temporaryDirectory(context);
  const result = runTelemetry(["setup", "--json"], localAppData);
  assert.equal(result.status, 0, result.stderr);
  const output: {
    configured: boolean;
    enabled: boolean;
    configPath: string;
    auditRoot: string;
    host: string;
  } = JSON.parse(result.stdout);
  assert.equal(output.configured, true);
  assert.equal(output.enabled, true);
  assert.equal(output.host, "copilot");
  assert.equal(output.configPath, join(localAppData, "ContextOverflow", "telemetry.json"));
  assert.equal(output.auditRoot, join(localAppData, "ContextOverflow", "telemetry"));
  assert.equal(await readFile(join(output.auditRoot, ".gitignore"), "utf8"), "*\n!.gitignore\n");

  const options = { platform: "win32" as const, environment: { LOCALAPPDATA: localAppData }, home: localAppData };
  assert.deepEqual(await readLocalTelemetryConfig(options), {
    schemaVersion: 1,
    enabled: true,
    auditRoot: output.auditRoot,
    host: "copilot",
  });
  assert.deepEqual(await resolveAutomaticPasteTelemetryConfig(options), {
    auditRoot: output.auditRoot,
    host: "copilot",
  });
});

test("telemetry status and disable reuse the same user-local configuration", async (context: TestContext) => {
  const localAppData = await temporaryDirectory(context);
  const auditRoot = join(localAppData, "custom-audit");
  const setup = runTelemetry(["setup", "--audit-root", auditRoot, "--host", "agency-copilot", "--json"], localAppData);
  assert.equal(setup.status, 0, setup.stderr);

  const status = runTelemetry(["status", "--json"], localAppData);
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual(JSON.parse(status.stdout), {
    configured: true,
    enabled: true,
    configPath: join(localAppData, "ContextOverflow", "telemetry.json"),
    auditRoot,
    host: "agency-copilot",
  });

  const disabled = runTelemetry(["disable", "--json"], localAppData);
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.equal(JSON.parse(disabled.stdout).enabled, false);
  const options = { platform: "win32" as const, environment: { LOCALAPPDATA: localAppData }, home: localAppData };
  assert.equal(await resolveAutomaticPasteTelemetryConfig(options), null);
  assert.equal(existsSync(auditRoot), true);
});

test("telemetry setup validates host and absolute audit-root selections", async (context: TestContext) => {
  const localAppData = await temporaryDirectory(context);
  const host = runTelemetry(["setup", "--host", "unknown"], localAppData);
  assert.equal(host.status, 1);
  assert.match(host.stderr, /copilot or agency-copilot/);
  const rootResult = runTelemetry(["setup", "--audit-root", "relative"], localAppData);
  assert.equal(rootResult.status, 1);
  assert.match(rootResult.stderr, /absolute ordinary audit root/);
});

test("legacy environment variables remain a compatibility override", async (context: TestContext) => {
  const localAppData = await temporaryDirectory(context);
  const legacyRoot = join(localAppData, "legacy-audit");
  const resolved = await resolveAutomaticPasteTelemetryConfig({
    platform: "win32",
    environment: {
      LOCALAPPDATA: localAppData,
      CONTEXT_OVERFLOW_AUDIT_ROOT: legacyRoot,
      CONTEXT_OVERFLOW_AUDIT_HOST: "agency-copilot",
    },
    home: localAppData,
  });
  assert.deepEqual(resolved, { auditRoot: legacyRoot, host: "agency-copilot" });
});

test("platform defaults keep configuration separate from audit state", () => {
  assert.deepEqual(localTelemetryPaths({
    platform: "linux",
    environment: {
      XDG_CONFIG_HOME: "/home/demo/config",
      XDG_STATE_HOME: "/home/demo/state",
    },
    home: "/home/demo",
  }), {
    configPath: join("/home/demo/config", "context-overflow", "telemetry.json"),
    defaultAuditRoot: join("/home/demo/state", "context-overflow", "telemetry"),
  });
});

test("the packaged CLI includes the one-time telemetry setup command", async (context: TestContext) => {
  const localAppData = await temporaryDirectory(context);
  const command = join(root, "dist", "context-overflow", "runtime", "cli.mjs");
  const setup = runTelemetry(["setup", "--json"], localAppData, command);
  assert.equal(setup.status, 0, setup.stderr);
  assert.equal(JSON.parse(setup.stdout).enabled, true);
  const status = runTelemetry(["status", "--json"], localAppData, command);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).configured, true);
});
