import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EVIDENCE_LIMITS, EvidenceLedgerSchema, IntakeOutputSchema } from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";
import { assertCliFailure, root, runCli, temporaryDirectory } from "./cli-helpers.ts";
import { assertOracle, assertOriginalProvenance } from "./evidence-helpers.ts";

const fixtures = fileURLToPath(new URL("../fixtures/intake", import.meta.url));

test("extract is a thin deterministic route over ordered file/stdin/paste intake with no changed input semantics", () => {
  const args = [
    "--request", "Diagnose the failing test.",
    "--source-id", "tests", "test-output.tap",
    "--source-id", "change", "change.diff",
    "--source-id", "pipe", "-",
    "--source-id", "note", "--text", "Synthetic run only.",
  ];
  const bytes = Buffer.from("\ufeffTypeError: \u{1f600}\r\n    at run (/src/a.ts:7:3)\r\n");
  const ingested = runCli(["ingest", ...args], fixtures, bytes);
  assert.equal(ingested.status, 0, ingested.stderr);
  const intake = IntakeOutputSchema.parse(JSON.parse(ingested.stdout));
  const expected = extractEvidence(intake);
  const extracted = runCli(["extract", ...args], fixtures, bytes);
  assert.equal(extracted.status, 0, extracted.stderr);
  assert.equal(extracted.stderr, "");
  assert.equal(extracted.stdout, `${JSON.stringify(expected, null, 2)}\n`);
  const ledger = EvidenceLedgerSchema.parse(JSON.parse(extracted.stdout));
  assert.deepEqual(ledger.intake, intake);
  assert.deepEqual(ledger.intake.sources.map(({ artifact }) => artifact.id), ["tests", "change", "pipe", "note"]);
  for (const span of ledger.evidence) {
    const source = ledger.intake.sources.find(({ artifact }) => artifact.id === span.artifactId);
    assert.ok(source);
    assertOriginalProvenance(source.artifact.content, span);
  }
  assert.equal(runCli(["extract", ...args], fixtures, bytes).stdout, extracted.stdout);
});

test("extract errors are source-specific and emit no partial JSON after input or evidence-bound failures", () => {
  assertCliFailure(["extract"], /Provide at least one source/);
  assertCliFailure(["extract", "--source-id", "bad", "-"], /Source "bad".*not valid UTF-8/, root, Buffer.from([0xff]));
  assertCliFailure(["extract", "--source-id", "same", "--text", "ERROR synthetic", "--source-id", "same", "-"], /Duplicate source ID/);
  assertCliFailure(["extract", "--source-id", "good", "--text", "ERROR synthetic", "--source-id", "missing", "absent.log"], /Source "missing".*ENOENT/, fixtures);
  assertCliFailure(["extract", "--source-id", "dense", "-"], /\[span-limit\].*Source "dense".*No partial ledger/,
    root, "not ok 1\n".repeat(EVIDENCE_LIMITS.maxSpans + 1));
});

test("commands in extracted artifacts remain inert even with explicit implement intent", async (context) => {
  const directory = await temporaryDirectory(context);
  const marker = join(directory, "must-not-exist.txt");
  const content = `Command: node -e "require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'synthetic')"\n`;
  const result = runCli(["extract", "--intent", "implement", "--source-id", "inert", "--text", content], directory);
  assert.equal(result.status, 0, result.stderr);
  const ledger = EvidenceLedgerSchema.parse(JSON.parse(result.stdout));
  assert.equal(ledger.intake.intent.intent, "implement");
  assert.ok(ledger.evidence.some((span) => span.category === "command"));
  assert.equal(ledger.intake.sources[0]?.artifact.content, content);
  await assert.rejects(() => stat(marker), { code: "ENOENT" });
});

test("actual extraction retains ANSI diagnostics, compiler coordinates and a BOM-prefixed stdin fence", () => {
  const ansi = "\u001b[31mERROR\u001b[0m failed\n";
  const compiler = "main.c:7:3: error: bad\n";
  const fenced = "\ufeff```ts\r\nreturn 1;\r\n```\r\n";
  const result = runCli([
    "extract", "--source-id", "ansi", "--text", ansi,
    "--source-id", "compiler", "--text", compiler, "--source-id", "bom", "-",
  ], root, Buffer.from(fenced));
  assert.equal(result.status, 0, result.stderr);
  const ledger = EvidenceLedgerSchema.parse(JSON.parse(result.stdout));
  assertOracle(ansi, ledger.evidence.filter((span) => span.artifactId === "ansi"), [
    { category: "error-message", content: "\u001b[31mERROR\u001b[0m failed" },
  ]);
  assertOracle(compiler, ledger.evidence.filter((span) => span.artifactId === "compiler"), [
    { category: "error-message", content: "main.c:7:3: error: bad" },
    { category: "path", content: "main.c" },
    { category: "line-number", content: "7" },
    { category: "line-number", content: "3" },
  ]);
  assertOracle(fenced, ledger.evidence.filter((span) => span.artifactId === "bom"), [
    { category: "code", content: "return 1;\r\n" },
  ]);
  assert.deepEqual(ledger.warnings.map((warning) => [warning.source.artifactId, warning.code]), [["bom", "unclassified-source"]]);
});
