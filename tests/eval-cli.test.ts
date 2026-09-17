import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, cp, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { PairedEvaluationReportSchema } from "@context-overflow/eval";
import { assertCliFailure, runCli, temporaryDirectory } from "./cli-helpers.ts";

test("real one-command CLI reports every bundled fixture offline without configuration, model access or arbitrary file reads", async (context) => {
  const directory = await temporaryDirectory(context);
  await writeFile(join(directory, "private-input.log"), "PRIVATE_INPUT_MUST_NOT_BE_READ");
  const output = join(directory, "reports");
  const result = runCli(["eval", "--repeat", "1", "--json", "--output", output], directory, undefined, 60_000);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const report = PairedEvaluationReportSchema.parse(JSON.parse(result.stdout));
  assert.equal(report.fixtures.length, 10);
  assert.equal(report.aggregate.newlyCountedAttempts, 0);
  assert.equal(report.aggregate.noRegression, "unavailable");
  assert.ok(!result.stdout.includes("PRIVATE_INPUT_MUST_NOT_BE_READ"));
  const files = await readdir(output);
  const json = files.find((name) => name.startsWith("report-") && name.endsWith(".json"));
  const human = files.find((name) => name.startsWith("report-") && name.endsWith(".md"));
  assert.ok(json && human);
  assert.deepEqual(JSON.parse(await readFile(join(output, json), "utf8")), report);
  assert.match(await readFile(join(output, human), "utf8"), /Real no-regression result: unavailable/);
  assert.ok(!files.some((name) => name.startsWith("allowance-")));
  assert.equal(await readFile(join(output, ".gitignore"), "utf8"), "*\n");
});

test("CLI rejects unapproved live execution, unsupported arbitrary sources and ambiguous/invalid caps before a call", async (context) => {
  const directory = await temporaryDirectory(context);
  const timeout = 30_000;
  assertCliFailure(["eval", "--live"], /explicit-consent-required/, directory, undefined, timeout);
  assertCliFailure(["eval", "--source-id", "private", ".\\private-input.log"], /Unknown option/, directory, undefined, timeout);
  assertCliFailure(["eval", "--text", "do not send"], /Unknown option/, directory, undefined, timeout);
  assertCliFailure(["eval", "--max-calls", "25"], /maxCalls/, directory, undefined, timeout);
  assertCliFailure(["eval", "--max-calls", "2", "--max-calls", "4"], /duplicate-evaluation-option/, directory, undefined, timeout);
  assertCliFailure(["eval", "--model", "auto"], /concrete coding model/, directory, undefined, timeout);
  assertCliFailure(["eval", "--repeat", "1.5"], /positive decimal integers/, directory, undefined, timeout);
  assertCliFailure(["eval", "--mode", "simulated-test"], /Unknown option/, directory, undefined, timeout);
});

test("portable built CLI contains fixtures/oracles/evaluation docs and produces offline reports with checkout imports denied", async (context) => {
  const directory = await temporaryDirectory(context);
  const bundle = join(directory, "portable-evaluation");
  await cp(new URL("../dist/context-overflow", import.meta.url), bundle, { recursive: true });
  const guard = join(directory, "bundle-guard.mjs");
  await copyFile(new URL("./fixtures/bundle-guard.mjs", import.meta.url), guard);
  const result = spawnSync(process.execPath, [
    "--import", pathToFileURL(guard).href, join(bundle, "runtime", "cli.mjs"), "eval", "--json",
    "--output", join(directory, "external-reports"),
  ], {
    cwd: directory, env: { ...process.env, CONTEXT_OVERFLOW_TEST_BUNDLE: bundle },
    encoding: "utf8", timeout: 60_000, maxBuffer: 2 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.error, undefined);
  const report = PairedEvaluationReportSchema.parse(JSON.parse(result.stdout));
  assert.equal(report.fixtures.length, 10);
  assert.equal(report.aggregate.countedAttempts, 0);
  assert.equal(report.aggregate.measuredRootCause, null);
  assert.match(await readFile(join(bundle, "EVALUATION.md"), "utf8"), /separate, synthetic-only boundary/);
  assert.equal(await readFile(join(bundle, "LICENSE"), "utf8"), await readFile(new URL("../LICENSE", import.meta.url), "utf8"));
});
