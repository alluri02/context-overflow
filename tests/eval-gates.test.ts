import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { hashBytes, evaluateEvidenceGate } from "@context-overflow/core";
import {
  PairedEvaluationReportSchema,
  TelemetryEventSchema,
  localTelemetry,
  runEvaluation,
} from "@context-overflow/eval";
import { FileSystemStore } from "@context-overflow/retrieval";
import { bundledFixtures } from "../packages/eval/dist/fixtures.js";
import { prepareFixture } from "../packages/eval/dist/gates.js";
import { oracleFor } from "../packages/eval/dist/oracles.js";
import { RESPONSE_INSTRUCTIONS } from "../packages/eval/dist/protocol.js";
import { MemoryStore } from "./reduction-helpers.ts";

async function directory(context: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "context-eval-gates-"));
  context.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("all independently authored synthetic families pass exact gates with full framed payload counts, without inference", async (context) => {
  const path = await directory(context);
  const { report, artifacts } = await runEvaluation({}, path);
  assert.equal(report.mode, "offline");
  assert.equal(report.fixtures.length, 10);
  assert.equal(report.attempts.length, 20);
  assert.equal(report.scope.eligibleRequestCount, 12);
  assert.equal(report.aggregate.countedAttempts, 0);
  assert.equal(report.aggregate.measuredRootCause, null);
  assert.equal(report.aggregate.noRegression, "unavailable");
  assert.ok(report.attempts.every((attempt) => attempt.score === null && attempt.endToEndMs === null
    && attempt.usage.inputTokens === null && attempt.response === null && attempt.outcome === "skipped"));
  for (const fixture of report.fixtures) {
    assert.equal(fixture.gate.status, "passed", `${fixture.id}: ${fixture.gate.failures.join("; ")}`);
    assert.equal(fixture.gate.expectedEvidence, fixture.gate.retainedEvidence, fixture.id);
    assert.equal(fixture.gate.provenanceChecked, fixture.gate.provenanceExact, fixture.id);
    assert.equal(fixture.gate.omissionCount, fixture.gate.exactOmissions, fixture.id);
    assert.equal(fixture.gate.sourceBytes, fixture.gate.reconstructedBytes, fixture.id);
    if (fixture.gate.minimumReduction !== null) assert.ok(fixture.gate.reductionFraction >= 0.4, fixture.id);
    assert.equal(fixture.original.contextTokens.tokenizer.method, "estimate");
    assert.equal(fixture.original.contextTokens.count, Math.ceil(fixture.original.utf8Bytes / 4));
    assert.equal(fixture.prepared.contextTokens.count, Math.ceil(fixture.prepared.utf8Bytes / 4));
    if (fixture.id === "tampered-package") {
      assert.equal(fixture.sufficiencyV2?.status, "unavailable");
      if (fixture.sufficiencyV2?.status !== "unavailable") throw new Error("Expected failed-integrity result.");
      assert.equal(fixture.sufficiencyV2.reason, "failed-integrity");
    } else {
      assert.equal(fixture.sufficiencyV2?.status, "scored");
      if (fixture.sufficiencyV2?.status !== "scored") throw new Error("Expected a prepared v2 score.");
      assert.equal(fixture.sufficiencyV2.report.phase, "prepared");
    }
  }
  const guards = report.fixtures.filter((fixture) => fixture.family === "guard");
  assert.equal(guards.length, 4);
  assert.ok(guards.every((fixture) => fixture.evidenceGate.decision === "gather-more-evidence" && !fixture.liveEligible));
  assert.equal(guards.find((fixture) => fixture.id === "tampered-package")?.gate.integrity, "rejected-as-expected");
  assert.deepEqual(PairedEvaluationReportSchema.parse(JSON.parse(await readFile(artifacts.json, "utf8"))), report);
  const human = await readFile(artifacts.markdown, "utf8");
  assert.match(human, /Real no-regression result: unavailable/);
  assert.match(human, /full payload/);
  const telemetry = JSON.parse(await readFile(artifacts.telemetry, "utf8"));
  assert.deepEqual(telemetry, localTelemetry(report));
  for (const event of telemetry) assert.ok(TelemetryEventSchema.safeParse(event).success);
  const store = await FileSystemStore.open(path, { create: false });
  for (const fixture of report.fixtures) {
    for (const side of ["original", "prepared"] as const) {
      const bytes = await store.getBlob(fixture[side].handle);
      assert.equal(hashBytes(bytes), fixture[side].hash);
      assert.equal(bytes.byteLength, fixture[side].utf8Bytes);
      assert.ok(Buffer.from(bytes).toString().includes(JSON.stringify(RESPONSE_INSTRUCTIONS).slice(1, -1)));
      assert.ok(!Buffer.from(bytes).toString().includes('"causalFacts"'));
      assert.ok(!Buffer.from(bytes).toString().includes('"oracleHash"'));
    }
  }
  const legacy = {
    ...report,
    fixtures: report.fixtures.map(({ sufficiencyV2: _sufficiencyV2, ...fixture }) => fixture),
  };
  const parsedLegacy = PairedEvaluationReportSchema.parse(legacy);
  assert.ok(parsedLegacy.fixtures.every((fixture) => fixture.sufficiencyV2 === null));
});

test("fixture oracles are independent, immutable and source-byte/occurrence exact, including BOM/CRLF/Unicode", async () => {
  const fixtures = bundledFixtures();
  assert.ok(Object.isFrozen(fixtures));
  for (const fixture of fixtures) {
    assert.ok(Object.isFrozen(fixture));
    assert.ok(Object.isFrozen(fixture.sources));
    assert.ok(Object.isFrozen(oracleFor(fixture.id)));
  }
  const fixture = fixtures.find((item) => item.id === "runtime-uninitialized");
  assert.ok(fixture);
  assert.equal(fixture.sources[0]?.text.charCodeAt(0), 0xfeff);
  assert.ok(fixture.sources[0]?.text.includes("\r\n"));
  const result = await prepareFixture(fixture, new MemoryStore());
  assert.ok(result.report.gate.assertions.some((assertion) => !assertion.requiredVisible && assertion.range.utf16.start > 1000));
  const first = result.report.gate.assertions[0];
  assert.ok(first);
  assert.equal(first.range.utf16.start, 1);
  assert.equal(first.range.utf8.start, 3);
  assert.equal(result.report.gate.status, "passed", result.report.gate.failures.join("; "));
  const unicode = fixtures.find((item) => item.id === "service-config");
  assert.ok(unicode?.sources[0]?.text.includes("\u03bb e\u0301\r\n"));
});

test("the evidence gate never proceeds on missing evidence, integrity or readiness", () => {
  const span = {
    id: "evidence:tests:0:15:failing-test", artifactId: "tests",
    range: { utf16: { start: 0, end: 15 }, utf8: { start: 0, end: 15 } },
    content: "not ok 1 - boom", category: "failing-test" as const, confidence: 0.98,
    protectionReason: "failed-test-line", hash: "sha256:0".padEnd(71, "0"),
  };
  const basic = {
    integrity: "validated" as const, readiness: { status: "ready" as const },
    sourceTypes: ["test-output" as const],
    sources: [{ id: "tests", name: "tests.tap", content: "not ok 1 - boom\n" }],
    evidence: [span], estimatedContextTokens: 1000, intent: "diagnose" as const,
  };
  for (const input of [
    basic,
    { ...basic, integrity: "failed" as const },
    { ...basic, integrity: "unvalidated" as const },
    { ...basic, evidence: [] },
    { ...basic, sourceTypes: [] },
    { ...basic, sourceTypes: ["unknown" as const] },
    { ...basic, readiness: { status: "blocked" as const, reasons: ["Conflicting outcome."] } },
    { ...basic, readiness: { status: "needs-evidence" as const, reasons: ["Missing frames."] } },
  ]) {
    const gate = evaluateEvidenceGate(input);
    assert.equal(gate.decision, "gather-more-evidence");
    assert.notEqual(gate.sufficiency.verdict, "sufficient");
    assert.match(gate.reasons.join(" "), /stronger model cannot recover missing facts/);
    assert.match(gate.uncertainty, /not approval, a model choice/);
    assert.match(gate.statement, /^Evidence sufficiency: \d+% /);
    assert.equal(Math.round(gate.sufficiency.requirements.reduce((sum, item) => sum + item.credit, 0)), gate.sufficiency.percent);
  }
});

test("telemetry rejects rather than forwards extra content, identity, secrets or model metadata", async (context) => {
  const { report } = await runEvaluation({ fixtureIds: ["unit-mismatch"] }, await directory(context));
  const event = localTelemetry(report)[0];
  assert.ok(event);
  for (const key of ["text", "source", "sourceId", "hash", "model", "sessionId", "path", "token", "email", "reason", "timestamp", "response"]) {
    assert.equal(TelemetryEventSchema.safeParse({ ...event, [key]: "PRIVATE_SENTINEL" }).success, false, key);
  }
  const serialized = JSON.stringify(localTelemetry(report));
  for (const fragment of ["unit-mismatch", "PRIVATE_SENTINEL", report.fixtureSetFingerprint, "delimiter"]) {
    assert.ok(!serialized.includes(fragment));
  }
});
