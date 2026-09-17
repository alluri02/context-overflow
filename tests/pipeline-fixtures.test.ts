import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

interface FixtureSource {
  id: string;
  displayName: string;
  path: string;
  role: string;
  sha256: string;
  byteLength: number;
}

interface FixtureScenario {
  id: string;
  task: { path: string; text: string };
  sources: FixtureSource[];
  expected: {
    workflow: string;
    failedTests?: { unit: string; count: number; names: string[] };
    assertions?: { test: string; expected: string; received: string; locator: { sourceId: string; line: number } }[];
    gapObservations?: { sourceId: string; line?: number; lineStart?: number; lineEnd?: number }[];
    conflictObservations?: { sourceId: string; lineStart: number; lineEnd: number }[];
  };
}

interface FixtureManifest {
  format: string;
  capturedFrom: { revision: string; branch: string; productionAlgorithmsUsedForExpectations: boolean };
  scenarios: FixtureScenario[];
}

const fixtureRoot = fileURLToPath(new URL("../fixtures/pipeline-pivot/", import.meta.url));
const manifestPath = resolve(fixtureRoot, "manifest.json");

async function loadManifest(): Promise<FixtureManifest> {
  return JSON.parse(await readFile(manifestPath, "utf8")) as FixtureManifest;
}

function hash(bytes: Buffer): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function linesOf(text: string): string[] {
  return text.split(/\r?\n/);
}

function assertRange(source: string, range: { lineStart?: number; lineEnd?: number; line?: number }): void {
  const lineCount = linesOf(source).length - (source.endsWith("\n") ? 1 : 0);
  const start = range.lineStart ?? range.line;
  const end = range.lineEnd ?? range.line;
  assert.ok(start !== undefined && end !== undefined);
  assert.ok(Number.isInteger(start) && Number.isInteger(end));
  assert.ok(start >= 1 && end >= start && end <= lineCount, `${start}-${end} is outside ${lineCount} lines`);
}

test("pipeline pivot fixtures are offline, complete, and mechanically hashed", async () => {
  const manifest = await loadManifest();
  assert.equal(manifest.format, "context-pipeline-pivot-fixtures-v1");
  assert.equal(manifest.capturedFrom.productionAlgorithmsUsedForExpectations, false);
  const ids = new Set<string>();
  const sourceById = new Map<string, { scenario: FixtureScenario; source: FixtureSource }>();

  for (const scenario of manifest.scenarios) {
    assert.ok(!ids.has(scenario.id), `duplicate scenario id ${scenario.id}`);
    ids.add(scenario.id);
    assert.ok(scenario.task.text.length > 0);
    const scenarioIds = new Set<string>();
    for (const source of scenario.sources) {
      assert.ok(!scenarioIds.has(source.id), `duplicate source id ${source.id}`);
      scenarioIds.add(source.id);
      assert.ok(!ids.has(source.id), `duplicate global source id ${source.id}`);
      ids.add(source.id);
      assert.equal(source.sha256, source.sha256.match(/^sha256:[0-9a-f]{64}$/)?.[0]);
      const path = resolve(fixtureRoot, source.path);
      assert.ok(path.startsWith(fixtureRoot), `source escapes fixture root: ${source.path}`);
      const bytes = await readFile(path);
      assert.equal(bytes.byteLength, source.byteLength, source.path);
      assert.equal(hash(bytes), source.sha256, source.path);
      sourceById.set(source.id, { scenario, source });
    }
    const taskSource = scenario.sources.find(({ path }) => path === scenario.task.path);
    assert.ok(taskSource);
    assert.equal(taskSource.role, "task");
    assert.equal(taskSource.sha256, hash(Buffer.from(scenario.task.text, "utf8")));
  }

  const unit = manifest.scenarios.find(({ id }) => id === "unit-test-noise");
  assert.ok(unit?.expected.failedTests);
  assert.equal(unit.expected.workflow, "bug_fix");
  assert.equal(unit.expected.failedTests.unit, "tests");
  assert.equal(unit.expected.failedTests.count, 2);
  assert.equal(new Set(unit.expected.failedTests.names).size, 2);
  assert.equal(unit.expected.assertions?.length, 2);
  for (const assertion of unit.expected.assertions ?? []) {
    assert.ok(assertion.expected !== assertion.received);
    assertRange(await readFile(resolve(fixtureRoot, sourceById.get(assertion.locator.sourceId)!.source.path), "utf8"), assertion.locator);
  }

  const tap = await readFile(resolve(fixtureRoot, "unit-test-noise/test-output.tap"), "utf8");
  assert.equal((tap.match(/^ok \d+ /gm) ?? []).length, 120);
  assert.equal((tap.match(/^not ok \d+ /gm) ?? []).length, 2);
  assert.match(tap, /# pass 120/);
  assert.match(tap, /# fail 2/);

  const ci = manifest.scenarios.find(({ id }) => id === "ci-noise-gap");
  assert.ok(ci);
  assert.equal(ci.expected.workflow, "ci_failure");
  const ciLog = await readFile(resolve(fixtureRoot, "ci-noise-gap/ci.log"), "utf8");
  assert.ok((ciLog.match(/^\[\d{3}\] progress:/gm) ?? []).length >= 150);
  assert.match(ciLog, /CI run 804, job build, step compile/);
  assert.match(ciLog, /Run: npm run build/);
  assert.match(ciLog, /app\.ts\(41,7\)/);
  assert.match(ciLog, /Output truncated: additional compiler detail was not captured\./);
  assert.match(ciLog, /Process completed with exit code 1\./);
  for (const observation of ci.expected.gapObservations ?? []) {
    assert.equal(observation.sourceId, "ci-log");
    assertRange(ciLog, observation);
  }

  const runtime = manifest.scenarios.find(({ id }) => id === "runtime-gap-conflict");
  assert.ok(runtime);
  assert.equal(runtime.expected.workflow, "ci_failure");
  const runtimeLog = await readFile(resolve(fixtureRoot, "runtime-gap-conflict/runtime.log"), "utf8");
  assert.ok((runtimeLog.match(/^worker progress /gm) ?? []).length >= 40);
  assert.match(runtimeLog, /run_id=worker-17/);
  assert.match(runtimeLog, /TypeError: payment worker failed/);
  assert.match(runtimeLog, /worker\.ts:18:9/);
  assert.match(runtimeLog, /inner exception omitted; see worker-inner\.txt/);
  assert.equal((runtimeLog.match(/^overall result: /gm) ?? []).length, 2);
  for (const observation of runtime.expected.conflictObservations ?? []) {
    assert.equal(observation.sourceId, "runtime-log");
    assertRange(runtimeLog, observation);
  }
});

test("legacy v1, v2, and v3 preparation artifacts are captured with stable nested identity", async () => {
  const golden = JSON.parse(await readFile(resolve(fixtureRoot, "legacy-preparations.json"), "utf8")) as {
    format: string;
    capturedFrom: string;
    records: { id: string; schemaVersion: number; rootBytes: string; documentBytes: string; preparedTextHash: string; root: Record<string, unknown>; transformations: unknown[]; readiness: Record<string, unknown> }[];
  };
  assert.equal(golden.format, "legacy-preparation-golden-v1");
  assert.equal(golden.capturedFrom, "451398d");
  assert.deepEqual(golden.records.map(({ schemaVersion }) => schemaVersion).sort(), [1, 2, 3]);
  assert.equal(new Set(golden.records.map(({ id }) => id)).size, 3);
  for (const record of golden.records) {
    for (const field of [record.rootBytes, record.documentBytes, record.preparedTextHash]) {
      assert.match(field, /^sha256:[0-9a-f]{64}$/);
    }
    assert.equal(record.root.schemaVersion, record.schemaVersion);
    assert.equal(typeof record.root.method, "string");
    assert.ok(Array.isArray(record.transformations));
    assert.equal(typeof record.readiness.status, "string");
  }
  const restored = golden.records.find(({ schemaVersion }) => schemaVersion === 2);
  assert.ok(restored);
  assert.ok(Array.isArray(restored.root.restorations));
  const scoped = golden.records.find(({ schemaVersion }) => schemaVersion === 3);
  assert.ok(scoped);
  assert.equal((scoped.root.scope as { kind: string }).kind, "explicit-source-range");
});
