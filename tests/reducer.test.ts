import assert from "node:assert/strict";
import test from "node:test";
import { PreparedContextSchema, countTokens, utf8EstimateTokenizer } from "@context-overflow/core";
import type { SourceMapping, Tokenizer } from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";
import { planReduction, prepareContext, retrieveContent, validatePreparedContext } from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore, assertExactCoverage, repetitiveFixtures } from "./reduction-helpers.ts";

test("curated repetitive payloads independently exceed 40% estimated reduction, including all rendered framing and handles", async (context) => {
  for (const { fixture, content } of await repetitiveFixtures()) {
    const intake = intakeOf([{ id: fixture.id, content }], "diagnose");
    const store = new MemoryStore();
    const result = await prepareContext(intake, store);
    const plan = planReduction(intake);
    const before = Math.ceil(Buffer.byteLength(plan.originalText, "utf8") / 4);
    const after = Math.ceil(Buffer.byteLength(result.document.context.preparedText, "utf8") / 4);
    const fraction = (before - after) / before;
    assert.ok(fraction >= fixture.minimumReduction, `${fixture.id}: ${fraction}`);
    assert.deepEqual(result.document.tokenChange, {
      before: countTokens(plan.originalText, utf8EstimateTokenizer),
      after: countTokens(result.document.context.preparedText, utf8EstimateTokenizer),
      delta: after - before,
    });
    assert.equal(result.document.tokenChange.before.tokenizer.method, "estimate");
    assert.equal(result.document.tokenChange.before.tokenizer.modelFamily, "unspecified");
    assert.ok(result.document.context.transformations.some((record) => record.operation === fixture.operation));
    assert.match(result.document.context.preparedText, /Case: blob:sha256:/);
    assert.match(result.document.context.preparedText, /Readiness: ready/);
    assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") > Buffer.byteLength(result.document.context.preparedText, "utf8"));
    PreparedContextSchema.parse(result.document);
    await assertExactCoverage(result, store);
    assert.deepEqual(result.root.intake, intake);
    context.diagnostic(`${fixture.id}: ${before} -> ${after} estimated tokens (${(fraction * 100).toFixed(2)}%); full rendered payload, utf8-bytes-div-4 v1.`);
  }
});

test("all repeated and overlapping protected occurrences retain distinct exact-source identity, even with shared blobs", async () => {
  const block = "TypeError: synthetic cache failure\n    at lookup (/synthetic/cache.ts:7:3)\n";
  const content = block.repeat(30);
  const intake = intakeOf([{ id: "first", content }, { id: "second", content }], "diagnose");
  const store = new MemoryStore();
  const result = await prepareContext(intake, store, { neighborLines: 0 });
  assert.equal(result.document.context.evidenceManifest.length, 6 * 30 * 2);
  assert.equal(new Set(result.document.context.evidenceManifest.map((span) => span.id)).size, 360);
  assert.deepEqual(result.document.context.evidenceManifest, extractEvidence(intake).evidence);
  assert.ok(result.document.evidenceCoverage.some((item) => item.outputRange === null));
  const shared = result.document.context.retrievalIndex.find((entry) => entry.sources.length === 2 && entry.byteLength === Buffer.byteLength(content));
  assert.ok(shared);
  assert.deepEqual(shared.sources.map((source) => source.artifactId), ["first", "second"]);
  assert.equal(shared.evidenceIds.length, 360);
  const omitted = result.document.evidenceCoverage.find((item) => item.outputRange === null);
  assert.ok(omitted);
  const occurrence = result.document.context.evidenceManifest.find((span) => span.id === omitted.evidenceId);
  assert.ok(occurrence);
  assert.deepEqual(Buffer.from(await retrieveContent(store, result.caseHandle, { evidenceId: occurrence.id })), Buffer.from(occurrence.content));
  await assertExactCoverage(result, store);
});

function retainedAt(mappings: readonly SourceMapping[], start: number, end: number): boolean {
  return mappings.some((mapping) => mapping.kind === "retained" && mapping.source.range.utf16.start <= start && mapping.source.range.utf16.end >= end);
}

test("neighbor counts preserve exact original causal lines at both boundaries and do not normalize CRLF", async () => {
  const before = Array.from({ length: 30 }, (_, index) => `ok ${index + 1} - synthetic before ${index}\r\n`);
  const failure = "not ok 100 - synthetic unique failure\r\n";
  const after = Array.from({ length: 30 }, (_, index) => `ok ${index + 101} - synthetic after ${index}\r\n`);
  const content = before.join("") + failure + after.join("");
  const intake = intakeOf([{ id: "neighbors", content }], "diagnose");
  for (const neighborLines of [0, 2, 7, 100]) {
    const store = new MemoryStore();
    const result = await prepareContext(intake, store, { neighborLines });
    const start = before.slice(0, Math.max(0, before.length - neighborLines)).join("").length;
    const end = before.join("").length + failure.length + after.slice(0, neighborLines).join("").length;
    assert.ok(retainedAt(result.document.mappings, start, end));
    await assertExactCoverage(result, store);
    if (neighborLines === 100) {
      assert.equal(result.document.context.transformations.length, 0);
      assert.equal(result.document.tokenChange.delta, 0);
    } else {
      assert.ok(result.document.context.transformations.length >= 1);
    }
  }
});

test("repeat folding keeps complete representatives and neighbor lines next to unique errors", async () => {
  const first = "ERROR synthetic unique before\n";
  const repeated = "INFO heartbeat ok\n".repeat(80);
  const last = "ERROR synthetic unique after\n";
  const result = await prepareContext(intakeOf([{ id: "repeat", content: first + repeated + last }], "diagnose"), new MemoryStore(), { neighborLines: 3 });
  assert.ok(retainedAt(result.document.mappings, 0, first.length + "INFO heartbeat ok\n".length * 3));
  assert.ok(retainedAt(result.document.mappings, first.length + repeated.length - "INFO heartbeat ok\n".length * 3, first.length + repeated.length + last.length));
  assert.ok(result.document.context.transformations.some((record) => record.operation === "collapse-repetition"));
});

test("unique errors, warnings, near duplicates, code/diffs, and unknown sources are never sacrificed to a target", async () => {
  const contents = [
    Array.from({ length: 40 }, (_, index) => `ERROR distinct synthetic failure ${index}\nWARN distinct causal detail ${index}\n`).join(""),
    "export const synthetic = true;\n" + "  return synthetic;\n".repeat(80),
    "diff --git a/synthetic.ts b/synthetic.ts\n--- a/synthetic.ts\n+++ b/synthetic.ts\n@@ -1 +1 @@\n-old\n+new\n",
    "unrecognized synthetic content\n".repeat(60),
  ];
  for (const [position, content] of contents.entries()) {
    const store = new MemoryStore();
    const result = await prepareContext(intakeOf([{ id: `source-${position}`, content }], "diagnose"), store, { neighborLines: 0 });
    assert.equal(result.document.context.transformations.length, 0);
    assert.ok(result.document.context.preparedText.includes(content));
    assert.equal(result.document.tokenChange.delta, 0);
    await assertExactCoverage(result, store);
  }
});

test("boilerplate folding is conservative, profitable, reversible and distinct from repeated evidence", async () => {
  const padding = Array.from({ length: 80 }, (_, index) => "-".repeat(index + 3) + "\n").join("");
  const content = `INFO synthetic startup\n${padding}ERROR synthetic unique failure\n`;
  const store = new MemoryStore();
  const result = await prepareContext(intakeOf([{ id: "boilerplate", content }], "diagnose"), store);
  assert.ok(result.document.context.transformations.some((record) => record.operation === "reduce-boilerplate"));
  assert.ok(result.document.context.transformations.every((record) => record.tokenChange.delta < 0));
  await assertExactCoverage(result, store);
});

test("timestamp-prefixed CI success and control lines remain reducible without hiding diagnostics", async () => {
  const line = (body: string, second: number) => `2026-09-18T12:04:11.${String(second).padStart(7, "0")}Z ${body}`;
  const content = [
    line("##[group]Run actions/checkout@v4", 1000000),
    line("##[endgroup]", 1000001),
    line("Prepare workflow directory", 1000002),
    line("Prepare all required actions", 1000003),
    line("Getting action download info", 1000004),
    line("Download action repository 'actions/checkout@v4'", 1000005),
    line("Download action repository 'actions/setup-node@v4'", 1000006),
    line("Complete job name: build", 1000007),
    line("Syncing repository: example/web-api", 1000008),
    line("Checking out the ref", 1000009),
    line("added 427 packages, and audited 428 packages in 5s", 1000010),
    line("found 0 vulnerabilities", 1000011),
    line("Post job cleanup.", 1000012),
    line("Cleaning up orphan processes", 1000013),
    line("INFO heartbeat ok", 1000014),
    line("INFO heartbeat ok", 1000015),
    line("INFO heartbeat ok", 1000016),
    line("INFO heartbeat ok", 1000017),
    line("INFO heartbeat ok", 1000018),
    line("INFO heartbeat ok", 1000019),
    line("INFO heartbeat ok", 1000020),
    line("src/invoices/invoice-mapper.ts(47,9): error TS2322: Type string is not assignable", 1000021),
    line("##[error]Process completed with exit code 2", 1000022),
  ].join("\r\n");
  const store = new MemoryStore();
  const result = await prepareContext(intakeOf([{ id: "github-actions", content }], "diagnose"), store);
  assert.ok(result.document.context.transformations.length > 0);
  assert.ok(result.document.tokenChange.delta < 0);
  assert.ok(result.document.context.transformations.some((record) =>
    record.operation === "fold-success" || record.operation === "reduce-boilerplate"));
  assert.match(result.document.context.preparedText, /error TS2322/);
  assert.match(result.document.context.preparedText, /Process completed with exit code 2/);
  assert.ok(result.document.context.evidenceManifest.some((span) => span.category === "timestamp"));
  assert.ok(result.document.evidenceCoverage.some((coverage) => coverage.outputRange === null));
  await assertExactCoverage(result, store);
});

test("repetition reduction never hides an explicit diagnostic truncation signal", async () => {
  const before = "INFO heartbeat ok\n".repeat(80);
  const marker = "[output truncated]\n";
  const after = "INFO heartbeat ok\n".repeat(80);
  const content = before + marker + after;
  const store = new MemoryStore();
  const result = await prepareContext(intakeOf([{ id: "truncated-repeat", content }], "diagnose"), store, { neighborLines: 0 });
  assert.ok(result.document.context.transformations.some((record) => record.operation === "collapse-repetition"));
  assert.ok(result.document.context.preparedText.includes(marker));
  assert.ok(retainedAt(result.document.mappings, before.length, before.length + marker.length));
  assert.equal(result.document.context.readiness.status, "needs-evidence");
  assert.ok(result.document.context.warnings.some((warning) => warning.code === "truncated-input"));
  await assertExactCoverage(result, store);
});

test("small inputs stay complete rather than spending more tokens on omission markers", async () => {
  const content = "ERROR short\nERROR short\n";
  const result = await prepareContext(intakeOf([{ id: "small", content }], "diagnose"), new MemoryStore(), { neighborLines: 0 });
  assert.equal(result.document.context.transformations.length, 0);
  assert.ok(result.document.context.preparedText.includes(content));
  assert.equal(result.document.tokenChange.delta, 0);
});

test("token adapters are used for actual rendered material and cannot be silently substituted on restart", async () => {
  const tokenizer: Tokenizer = {
    descriptor: { name: "synthetic-byte-estimator", version: "1", modelFamily: "unspecified", method: "estimate", limitations: ["Synthetic byte-count adapter; not a model tokenizer."] },
    countTokens: (text) => Buffer.byteLength(text, "utf8"),
  };
  const intake = intakeOf([{ id: "adapter", content: "ERROR synthetic repeated\n".repeat(100) }], "diagnose");
  const store = new MemoryStore();
  const result = await prepareContext(intake, store, { neighborLines: 0 }, tokenizer);
  assert.equal(result.document.tokenChange.after.count, Buffer.byteLength(result.document.context.preparedText));
  await validatePreparedContext(intake, result.document, store, { neighborLines: 0 }, tokenizer);
  await assert.rejects(() => retrieveContent(store, result.caseHandle, { handle: result.document.context.retrievalIndex[0]?.handle ?? "" }), /different tokenizer/);
});

test("nonmonotone tokenizers cannot admit cost-increasing final markers or leave gaps in transformation identities", async () => {
  const tokenizer: Tokenizer = {
    descriptor: {
      name: "synthetic-dictionary-estimator", version: "1", modelFamily: "unspecified", method: "estimate",
      limitations: ["Synthetic dictionary counts are not model usage; identifier token cost is not monotone in byte length."],
    },
    countTokens: (text) => Buffer.byteLength(text.replaceAll("transform-4096", "X"), "utf8"),
  };
  const first = "ERROR x\n".repeat(17);
  const initial = await prepareContext(intakeOf([{ id: "s", content: first }], "diagnose"), new MemoryStore(), { neighborLines: 0 }, tokenizer);
  assert.equal(initial.document.context.transformations.length, 0, "The placeholder is cheaper, but the actual transform-1 would increase tokens.");
  assert.equal(initial.document.tokenChange.delta, 0);
  assert.ok(initial.document.context.preparedText.includes(first));

  const content = first + "WARN unique separator\n" + "ERROR synthetic long repeated failure\n".repeat(100);
  const store = new MemoryStore();
  const result = await prepareContext(intakeOf([{ id: "s", content }], "diagnose"), store, { neighborLines: 0 }, tokenizer);
  assert.ok(retainedAt(result.document.mappings, 0, first.length));
  assert.deepEqual(result.document.context.transformations.map((record) => record.id), ["transform-1"]);
  assert.ok(result.document.context.transformations.every((record) => record.tokenChange.delta < 0));
  await assertExactCoverage(result, store);
});

test("nonadditive whole-payload costs retain full context even when every local replacement appears profitable", async () => {
  const tokenizer: Tokenizer = {
    descriptor: {
      name: "synthetic-context-estimator", version: "1", modelFamily: "unspecified", method: "estimate",
      limitations: ["Synthetic context-dependent count adapter, not model usage."],
    },
    countTokens: (text) => Buffer.byteLength(text, "utf8")
      + (text.startsWith("Context Overflow v1") && text.includes("[transform-") ? 1_000_000 : 0),
  };
  const content = "ERROR synthetic repeat\n".repeat(100);
  const store = new MemoryStore();
  const result = await prepareContext(intakeOf([{ id: "s", content }], "diagnose"), store, { neighborLines: 0 }, tokenizer);
  assert.equal(result.document.context.transformations.length, 0);
  assert.equal(result.document.tokenChange.delta, 0);
  assert.equal(result.document.context.retrievalIndex.length, 1);
  assert.ok(result.document.context.preparedText.includes(content));
  await assertExactCoverage(result, store);
});

test("readiness maps every extraction uncertainty and explicitly blocks basic conflicting singleton claims", async () => {
  const cases = [
    { content: "TypeError: synthetic\n    at broken (\n", expected: "truncated-input", readiness: "needs-evidence", origin: "truncated-stack-trace" },
    { content: "TypeError: synthetic\n[output truncated]\n", expected: "truncated-input", readiness: "needs-evidence", origin: "truncated-stack-trace" },
    { content: "\ufeff```ts\r\nreturn true;\r\n", expected: "malformed-input", readiness: "needs-evidence", origin: "unterminated-code-fence" },
    { content: "diff --git a/a b/a\n@@ -1,2 +1,2 @@\n-old\n+new\n", expected: "truncated-input", readiness: "needs-evidence", origin: "incomplete-diff" },
    { content: "unknown synthetic text\n", expected: "missing-evidence", readiness: "needs-evidence", origin: "no-recognized-evidence" },
    { content: "INFO ordinary synthetic event\n", expected: "missing-evidence", readiness: "needs-evidence", origin: "no-recognized-evidence" },
    { content: "INFO overall result: passed\nERROR synthetic failed\nINFO overall result: failed\n", expected: "conflicting-evidence", readiness: "blocked" },
    { content: "INFO exit code: 0\nERROR synthetic failed\nINFO exit code: 1\n", expected: "conflicting-evidence", readiness: "blocked" },
  ];
  for (const { content, expected, readiness, origin } of cases) {
    const store = new MemoryStore();
    const result = await prepareContext(intakeOf([{ id: "uncertain", content }], "diagnose"), store);
    assert.equal(result.document.context.readiness.status, readiness);
    assert.ok(result.document.context.warnings.some((warning) => warning.code === expected));
    if (origin !== undefined) {
      assert.ok(result.document.context.warnings.some((warning) => warning.message.startsWith(`[${origin}]`)));
    }
    for (const warning of result.document.context.warnings) {
      for (const reference of warning.sources) {
        assert.equal(reference.artifactId, "uncertain");
        assert.ok(reference.range.utf16.end <= content.length);
      }
    }
    await assertExactCoverage(result, store);
  }
  const noIntent = await prepareContext(intakeOf([{ id: "no-task", content: "ERROR synthetic failure\n" }]), new MemoryStore());
  assert.equal(noIntent.document.context.readiness.status, "needs-evidence");
  assert.ok(noIntent.document.context.warnings.some((warning) => warning.sources.length === 0));
});
