import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { FactsSchema, FreshnessSchema, ReceiptSchema } from "../apps/plugin/dist/contracts.js";
import type { ReceiptSummary } from "@context-overflow/review";
import { pluginFixture } from "./plugin-helpers.ts";
import { runCli } from "./cli-helpers.ts";

const signal = () => new AbortController().signal;

test("receipt, MCP facts and CLI inspect read the same persisted pipeline assessment", async (context) => {
  const fixture = await pluginFixture(context);
  const content = [
    "FAIL missing.ts",
    "Error: expected one",
    "    at run (C:\\workspace\\present.log:7:3)",
    "Command: npm test",
  ].join("\n") + "\n";
  await writeFile(join(fixture.workspace, "synthetic.log"), content);

  const prepared = await fixture.prepare();
  const anchor = prepared.binding.anchorCaseHandle;
  const bound = { anchor, binding: prepared.binding };
  const receipt = ReceiptSchema.parse(await fixture.runtime.call("context_receipt", { anchor }, signal()));
  const facts = FactsSchema.parse(await fixture.runtime.call("context_facts", bound, signal()));
  const cli = runCli([
    "review", "inspect", "--store", fixture.config.value.store, "--case", anchor, "--json",
  ], fixture.directory);
  assert.equal(cli.status, 0, cli.stderr);
  const cliReceipt = JSON.parse(cli.stdout) as ReceiptSummary;

  assert.equal(receipt.schemaVersion, 2);
  if (receipt.schemaVersion !== 2) throw new Error("Expected transport receipt v2.");
  assert.ok(facts.pipeline);
  assert.equal(cliReceipt.schemaVersion, 2);
  if (cliReceipt.schemaVersion !== 2) throw new Error("Expected CLI pipeline receipt v2.");
  assert.deepEqual(receipt.pipeline.classification, {
    label: cliReceipt.pipeline.classification.label,
    routing: cliReceipt.pipeline.classification.routing,
    classifierVersion: cliReceipt.pipeline.classification.classifierVersion,
    confidence: cliReceipt.pipeline.classification.confidence,
    decisionType: cliReceipt.pipeline.classification.decisionType,
    ciScore: cliReceipt.pipeline.classification.ciScore,
    bugFixScore: cliReceipt.pipeline.classification.bugFixScore,
    matchedFeatures: cliReceipt.pipeline.classification.matchedFeatures,
    ambiguous: cliReceipt.pipeline.classification.ambiguous,
    reason: cliReceipt.pipeline.classification.reason,
  });
  assert.equal(facts.pipeline.classification.label, receipt.pipeline.classification.label);
  assert.equal(facts.pipeline.classification.routing, receipt.pipeline.classification.routing);
  assert.equal(facts.pipeline.classification.classifierVersion, "binary-workflow-rules-v2");
  assert.equal(facts.pipeline.classification.decisionType, receipt.pipeline.classification.decisionType);
  assert.equal(facts.pipeline.classification.ciScore, receipt.pipeline.classification.ciScore);
  assert.equal(facts.pipeline.classification.bugFixScore, receipt.pipeline.classification.bugFixScore);
  assert.deepEqual(facts.pipeline.classification.matchedFeatures, receipt.pipeline.classification.matchedFeatures);
  assert.equal(receipt.pipeline.policy.classifierVersion, "binary-workflow-rules-v2");
  assert.equal(receipt.pipeline.policy.analysisVersion, cliReceipt.pipeline.policy.analysisVersion);
  assert.equal(receipt.pipeline.policy.reductionPolicyVersion, cliReceipt.pipeline.policy.reductionPolicy.version);

  const compactEvaluations = receipt.pipeline.cq.evaluations.map(({ detectorId, category, outcome }) =>
    ({ detectorId, category, outcome }));
  const cliEvaluations = cliReceipt.pipeline.cq.evaluations.map(({ detectorId, category, outcome }) =>
    ({ detectorId, category, outcome }));
  assert.deepEqual(compactEvaluations, cliEvaluations);
  assert.deepEqual(facts.pipeline.cq.evaluations, cliReceipt.pipeline.cq.evaluations);
  assert.equal(receipt.pipeline.cq.findingCount, facts.pipeline.cq.findings.length);
  assert.equal(receipt.pipeline.cq.compression.outcome, facts.pipeline.cq.compression.outcome);
  assert.equal(receipt.pipeline.cq.compression.operationCount, facts.pipeline.cq.compression.operations.length);
  assert.equal(receipt.pipeline.cq.compression.outcome, cliReceipt.pipeline.cq.compression.outcome);
  assert.equal(receipt.pipeline.cq.compression.operationCount, cliReceipt.pipeline.cq.compression.operations.length);
});

test("a named file that was not captured is never reported as an exact source match", async (context) => {
  const fixture = await pluginFixture(context);
  await writeFile(join(fixture.workspace, "synthetic.log"), [
    "FAIL missing.ts",
    "Error: expected one",
    "Command: npm test",
  ].join("\n") + "\n");
  const receipt = await fixture.prepare();
  const facts = FactsSchema.parse(await fixture.runtime.call("context_facts", {
    anchor: receipt.binding.anchorCaseHandle,
    binding: receipt.binding,
  }, signal()));
  assert.ok(facts.pipeline);
  assert.equal(facts.pipeline.cq.sourceMatches.exactContentMatches.length, 0);
  assert.equal(facts.pipeline.cq.sourceMatches.matches.some((match) => match.sourceIds.includes("selected")), false);
});

test("configured freshness replaces the persisted CQ-07 comparison instead of leaving stale facts", async (context) => {
  const fixture = await pluginFixture(context);
  const receipt = await fixture.prepare();
  const bound = { anchor: receipt.binding.anchorCaseHandle, binding: receipt.binding };
  await fixture.runtime.call("context_freshness", bound, signal());
  await writeFile(join(fixture.workspace, "synthetic.log"), "ERROR changed after capture\n");
  const stale = FreshnessSchema.parse(await fixture.runtime.call("context_freshness", bound, signal()));
  assert.equal(stale.status, "mismatch");
  const facts = FactsSchema.parse(await fixture.runtime.call("context_facts", {
    anchor: stale.receipt.binding.anchorCaseHandle,
    binding: stale.receipt.binding,
  }, signal()));
  assert.ok(facts.pipeline);
  assert.equal(facts.pipeline.cq.evaluations.find(({ detectorId }) => detectorId === "CQ-07")?.outcome, "detected");
  assert.equal(facts.signals.signals.find(({ id }) => id === "CQ-07")?.status, "absent");
});
