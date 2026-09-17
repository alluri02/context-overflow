import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { countTokens, hashText, utf8EstimateTokenizer } from "@context-overflow/core";
import { demoScenario, SCENARIO_VERSION } from "@context-overflow/eval";
import { readCaseFile, verifyCaseFile } from "@context-overflow/casefile";
import { runCli, root } from "./cli-helpers.ts";

async function workspace(context: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "context-demo-test-"));
  context.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("the bundled scenario is immutable, large, and hides the cause behind a red herring", () => {
  const scenario = demoScenario();
  assert.equal(scenario.version, SCENARIO_VERSION);
  assert.ok(Object.isFrozen(scenario));
  assert.ok(Object.isFrozen(scenario.dump));
  assert.ok(Object.isFrozen(scenario.recorded));
  const tokens = countTokens(scenario.dump.text, utf8EstimateTokenizer).count;
  assert.ok(tokens > 150_000, `the dump must be a realistic overflow, got ${tokens}`);
  assert.ok(Buffer.byteLength(scenario.dump.text, "utf8") <= 1024 * 1024, "the dump must stay inside the intake source limit");

  const herringAt = scenario.dump.text.indexOf("HttpRequestException");
  const causeAt = scenario.dump.text.indexOf("Unhandled exception while settling");
  assert.ok(herringAt > 0 && causeAt > 0);
  assert.ok(causeAt - herringAt > 600_000, "the true failure must be buried far below the red herring");
  assert.ok(scenario.dump.text.slice(herringAt, causeAt).split("\n").length > 4_000);

  assert.ok(scenario.dump.text.includes(" ---> [inner exception elided"));
  assert.ok(!scenario.dump.text.includes("FormatException"), "the dump must not contain the inner failure");
  assert.ok(scenario.missing.text.includes("System.FormatException"));
  assert.ok(scenario.dump.text.includes(scenario.missing.filename), "the dump must name the artifact it is missing");
  assert.ok(!scenario.dump.text.includes("Command:"), "the dump must not carry a reproduction command");
  assert.ok(scenario.missing.text.includes("Command: dotnet run"));

  const [baseline, prepared] = scenario.recorded;
  assert.equal(baseline?.side, "raw-dump");
  assert.equal(baseline?.verdict, "wrong");
  assert.match(baseline?.recordingSource ?? "", /replayed offline, not a live call/);
  assert.equal(prepared?.side, "prepared-case");
  assert.equal(prepared?.verdict, "correct");
  assert.match(prepared?.recordingSource ?? "", /replayed offline, not a live call/);
});

test("the scenario text is byte-stable so demo digests do not drift", () => {
  const scenario = demoScenario();
  assert.equal(hashText(scenario.dump.text), hashText(demoScenario().dump.text));
  assert.equal(scenario.dump.text, demoScenario().dump.text);
  assert.equal(scenario.tests.text, demoScenario().tests.text);
  assert.equal(scenario.missing.text, demoScenario().missing.text);
});

test("the demo runs offline and reports the evidence flip, the fail-closed attack and a verified case file", async (context) => {
  const path = await workspace(context);
  const out = join(path, "run");
  const result = runCli(["demo", "--out", out, "--json"], root, undefined, 180_000);
  assert.equal(result.status, 0, result.stderr);
  const start = result.stdout.indexOf('{\n  "kind": "context-overflow-demo"');
  assert.ok(start >= 0, result.stdout.slice(0, 400));
  const report = JSON.parse(result.stdout.slice(start));

  assert.equal(report.scenario, SCENARIO_VERSION);
  assert.equal(report.baseline.verdict, "wrong");
  assert.equal(report.preparedAnswer.verdict, "correct");
  assert.equal(report.sufficiency.before, 43);
  assert.equal(report.sufficiency.after, 92);
  assert.equal(report.sufficiency.delta, 49);
  assert.deepEqual(report.sufficiency.supplied, ["/var/log/payments/settlement-inner-8f2c1.txt"]);
  assert.ok(report.sufficiency.resolved.includes("causal-chain"));
  assert.ok(report.namedButAbsent.includes("/var/log/payments/settlement-inner-8f2c1.txt"));
  assert.equal(report.gate.before, "gather-more-evidence");

  assert.equal(report.attack.failClosed, true);
  assert.equal(report.attack.accepted, 0);
  assert.equal(report.attack.notApplicable, 0);
  assert.equal(report.attack.refused, 6);

  assert.ok(report.replayTokens < report.dump.tokens * 0.11, "the replayable case must be at least 89% smaller than the dump");
  const file = readCaseFile(await readFile(report.caseFile.path));
  assert.deepEqual(verifyCaseFile(file).file, file);
  assert.equal(file.bodyDigest, report.caseFile.bodyDigest);
  const issue = await readFile(report.issueBody, "utf8");
  assert.match(issue, /## Evidence sufficiency: 92% \(partial\)/);
  assert.match(issue, /Named by the failure but not in this case/);
});

test("the demo declines to leave a workspace behind unless asked", async (context) => {
  const path = await workspace(context);
  const result = runCli(["demo", "--json"], path, undefined, 180_000);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout.slice(result.stdout.indexOf('{\n  "kind": "context-overflow-demo"')));
  await assert.rejects(readFile(report.caseFile.path));
});
