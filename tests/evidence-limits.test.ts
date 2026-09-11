import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { EVIDENCE_LIMITS, INTAKE_LIMITS } from "@context-overflow/core";
import { EvidenceLimitError, extractEvidence } from "@context-overflow/evidence";
import { root } from "./cli-helpers.ts";
import { intakeOf } from "./evidence-helpers.ts";

function boundedExtraction(content: string, copies = 1) {
  const script = `
    import { readFileSync } from "node:fs";
    import { extractEvidence, EvidenceLimitError } from "@context-overflow/evidence";
    import { intakeOf } from "./tests/evidence-helpers.ts";
    const content = readFileSync(0, "utf8");
    try {
      const ledger = extractEvidence(intakeOf(Array.from({ length: ${copies} }, (_, i) => ({ id: "source-" + i, content }))));
      process.stdout.write(JSON.stringify({
        spans: ledger.evidence.length,
        bytes: ledger.intake.sources.reduce((sum, source) => sum + source.artifact.byteLength, 0),
        last: ledger.evidence.at(-1)?.range ?? null,
        warnings: ledger.warnings.length
      }));
    } catch (error) {
      if (!(error instanceof EvidenceLimitError)) throw error;
      process.stderr.write(error.code + ": " + error.message);
      process.exitCode = 1;
    }
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root, input: content, encoding: "utf8", timeout: 15_000, maxBuffer: 1024 * 1024,
  });
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.signal, null, "Extraction must finish within the bounded subprocess deadline.");
  return result;
}

test("the inclusive occurrence bound preserves every dense-log occurrence without quadratic prefix encoding", () => {
  const content = "not ok 1\n".repeat(EVIDENCE_LIMITS.maxSpans);
  const result = boundedExtraction(content);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.spans, EVIDENCE_LIMITS.maxSpans);
  assert.equal(output.bytes, Buffer.byteLength(content));
  assert.deepEqual(output.last, {
    utf16: { start: content.length - 9, end: content.length - 1 },
    utf8: { start: content.length - 9, end: content.length - 1 },
  });
  const exceeded = boundedExtraction(`${content}not ok 1\n`);
  assert.equal(exceeded.status, 1);
  assert.equal(exceeded.stdout, "");
  assert.match(exceeded.stderr, /span-limit:.*No partial ledger was produced/);
});

test("1 MiB adversarial near-matches and ANSI runs complete without rewriting or silent truncation", () => {
  const cases = [
    `version${" ".repeat(INTAKE_LIMITS.maxSourceBytes - 7)}`,
    `request_id${" ".repeat(INTAKE_LIMITS.maxSourceBytes - 10)}`,
    "A".repeat(INTAKE_LIMITS.maxSourceBytes),
    `${"A".repeat(INTAKE_LIMITS.maxSourceBytes - 9)}Exception`,
    `1.${"1".repeat(INTAKE_LIMITS.maxSourceBytes - 2)}`,
    `    at run ()${"\u001b[0m".repeat(Math.floor((INTAKE_LIMITS.maxSourceBytes - 14) / 4))}x`,
  ];
  for (const content of cases) {
    const result = boundedExtraction(content);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).bytes, Buffer.byteLength(content));
  }
});

test("the 4 MiB aggregate intake bound is accepted without pretending marker-free input has evidence", () => {
  const content = "\u{1f600}".repeat(INTAKE_LIMITS.maxSourceBytes / 4);
  const result = boundedExtraction(content, 4);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.bytes, INTAKE_LIMITS.maxTotalBytes);
  assert.equal(output.spans, 0);
  assert.equal(output.warnings, 8);
});

test("overlapping content has an explicit byte budget and never yields a partially protected batch", () => {
  const prefix = "export const sample = true;\ndiff --git a/a.ts b/a.ts\n```text\n@@ -1 +1 @@\n-";
  const suffix = "\n+ERROR ";
  const ending = "\n```\n";
  const bodySize = INTAKE_LIMITS.maxSourceBytes - prefix.length - suffix.length - ending.length;
  const content = prefix + "x".repeat(Math.floor(bodySize / 2)) + suffix + "x".repeat(Math.ceil(bodySize / 2)) + ending;
  assert.equal(Buffer.byteLength(content), INTAKE_LIMITS.maxSourceBytes);
  const result = boundedExtraction(content, 4);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /content-limit:.*No partial ledger was produced/);
});

test("warning limits are inclusive, independently bounded, and cannot silently discard trace uncertainty", () => {
  const prefix = "TypeError: synthetic\n";
  const frame = "    at broken (\n";
  const result = extractEvidence(intakeOf([{ id: "warnings", content: prefix + frame.repeat(EVIDENCE_LIMITS.maxWarnings) }]));
  assert.equal(result.warnings.length, EVIDENCE_LIMITS.maxWarnings);
  assert.throws(() => extractEvidence(intakeOf([{
    id: "warnings", content: prefix + frame.repeat(EVIDENCE_LIMITS.maxWarnings + 1),
  }])), (error: unknown) => error instanceof EvidenceLimitError && error.code === "warning-limit");
});
