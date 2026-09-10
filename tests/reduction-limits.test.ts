import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { EVIDENCE_LIMITS, INTAKE_LIMITS, PREPARATION_LIMITS, PreparedContextSchema, ReductionOptionsSchema } from "@context-overflow/core";
import { root } from "./cli-helpers.ts";

function boundedPreparation(content: string, copies = 1, neighborLines = 2) {
  const script = `
    import { readFileSync } from "node:fs";
    import { prepareContext, PreparationLimitError } from "@context-overflow/reducer";
    import { EvidenceLimitError } from "@context-overflow/evidence";
    import { intakeOf } from "./tests/evidence-helpers.ts";
    import { MemoryStore } from "./tests/reduction-helpers.ts";
    const content = readFileSync(0, "utf8");
    const store = new MemoryStore();
    try {
      const intake = intakeOf(Array.from({ length: ${copies} }, (_, i) => ({ id: "bounded-" + i, content })), "diagnose");
      const result = await prepareContext(intake, store, { neighborLines: ${neighborLines} });
      process.stdout.write(JSON.stringify({
        integrity: result.integrity,
        spans: result.document.context.evidenceManifest.length,
        coverage: result.document.evidenceCoverage.length,
        last: result.document.context.evidenceManifest.at(-1)?.range ?? null,
        bytes: result.root.intake.sources.reduce((sum, source) => sum + source.artifact.byteLength, 0),
        transformations: result.document.context.transformations.length,
        readiness: result.document.context.readiness.status,
        reduction: -result.document.tokenChange.delta / result.document.tokenChange.before.count
      }));
    } catch (error) {
      if (!(error instanceof PreparationLimitError || error instanceof EvidenceLimitError)) throw error;
      if (store.packages.size !== 0) throw new Error("A failed bound published a partial package.");
      process.stderr.write(error.code + ": " + error.message);
      process.exitCode = 1;
    }
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root, input: content, encoding: "utf8", timeout: 60_000, maxBuffer: 1024 * 1024,
  });
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.signal, null, "Preparation must complete within the bounded subprocess deadline.");
  return result;
}

test("65,536 dense protected occurrences survive full preparation, canonical validation and storage coverage", () => {
  const content = "not ok 1\n".repeat(EVIDENCE_LIMITS.maxSpans);
  const result = boundedPreparation(content);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.integrity, "validated");
  assert.equal(output.spans, EVIDENCE_LIMITS.maxSpans);
  assert.equal(output.coverage, EVIDENCE_LIMITS.maxSpans);
  assert.equal(output.bytes, Buffer.byteLength(content));
  assert.ok(output.reduction > 0.4);
  assert.deepEqual(output.last, {
    utf16: { start: content.length - 9, end: content.length - 1 },
    utf8: { start: content.length - 9, end: content.length - 1 },
  });
  const exceeded = boundedPreparation(`${content}not ok 1\n`);
  assert.equal(exceeded.status, 1);
  assert.equal(exceeded.stdout, "");
  assert.match(exceeded.stderr, /span-limit:.*No partial ledger/);
});

test("the 4 MiB Unicode source limit remains intact rather than being compressed or mistaken for readiness", () => {
  const content = "\u{1f600}".repeat(INTAKE_LIMITS.maxSourceBytes / 4);
  const result = boundedPreparation(content, 4);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.bytes, INTAKE_LIMITS.maxTotalBytes);
  assert.equal(output.spans, 0);
  assert.equal(output.transformations, 0);
  assert.equal(output.readiness, "needs-evidence");
});

test("physical-line limits are inclusive and exceedance is explicit without a partial stored package", () => {
  const accepted = boundedPreparation("\n".repeat(PREPARATION_LIMITS.maxLines));
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).bytes, PREPARATION_LIMITS.maxLines);
  const exceeded = boundedPreparation("\n".repeat(PREPARATION_LIMITS.maxLines + 1));
  assert.equal(exceeded.status, 1);
  assert.equal(exceeded.stdout, "");
  assert.match(exceeded.stderr, /line-limit:.*No partial package/);
});

test("bounded adversarial near-matches and long repeated units do not induce unbounded reduction scans", () => {
  const cases = [
    "A".repeat(INTAKE_LIMITS.maxSourceBytes),
    `ERROR ${"x".repeat(INTAKE_LIMITS.maxSourceBytes - 6)}`,
    `ERROR synthetic\n${"INFO heartbeat ok\n".repeat(100)}WARN unique synthetic boundary\n`.repeat(400),
    "ERROR unique synthetic header\n" + Array.from({ length: 17 }, (_, position) => `INFO synthetic unit ${position}\n`).join("").repeat(500),
  ];
  for (const content of cases) {
    const result = boundedPreparation(content);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).bytes, Buffer.byteLength(content));
  }
});

test("the transformation budget is inclusive and never silently drops an attribution record", () => {
  const repeated = "ERROR synthetic repeated diagnostic with enough fixed padding\n".repeat(5);
  const content = Array.from({ length: PREPARATION_LIMITS.maxTransformations / 2 }, (_, position) =>
    repeated + `INFO unique synthetic boundary ${position}\n`).join("");
  const accepted = boundedPreparation(content, 2, 0);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).transformations, PREPARATION_LIMITS.maxTransformations);
  const exceeded = boundedPreparation(content + repeated + "INFO unique synthetic final boundary\n", 2, 0);
  assert.equal(exceeded.status, 1);
  assert.equal(exceeded.stdout, "");
  assert.match(exceeded.stderr, /transformation-limit:.*No partial package/);
});

test("serialized package schemas preflight work bounds and reduction options never silently clamp", () => {
  for (const neighborLines of [-1, 101, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(ReductionOptionsSchema.safeParse({ neighborLines }).success, false);
  }
  assert.equal(ReductionOptionsSchema.parse({ neighborLines: 100 }).neighborLines, 100);
  const oversized = {
    context: { evidenceManifest: Array.from({ length: EVIDENCE_LIMITS.maxSpans + 1 }, () => null) },
  };
  const parsed = PreparedContextSchema.safeParse(oversized);
  assert.equal(parsed.success, false);
  if (!parsed.success) {
    assert.match(parsed.error.issues[0]?.message ?? "", /exceeds its limit/);
  }
});
