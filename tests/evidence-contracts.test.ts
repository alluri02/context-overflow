import assert from "node:assert/strict";
import test from "node:test";
import {
  ContractError,
  EVIDENCE_LIMITS,
  EvidenceLedgerSchema,
  EvidenceSpanSchema,
  ExtractionInputSchema,
  INTAKE_LIMITS,
  SourceError,
  validateEvidenceLedger,
} from "@context-overflow/core";
import type { EvidenceLedger } from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";
import { independentHash, intakeOf } from "./evidence-helpers.ts";

function sampleLedger(): EvidenceLedger {
  return extractEvidence(intakeOf([{ id: "source", content: "ERROR abc\nERROR def\n" }]));
}

function updateIdentity(ledger: EvidenceLedger, position: number): void {
  const span = ledger.evidence[position];
  const rank = ledger.ranking[position];
  assert.ok(span && rank);
  span.id = `evidence:${span.artifactId}:${span.range.utf16.start}:${span.range.utf16.end}:${span.category}`;
  rank.evidenceId = span.id;
}

test("ledger schema rejects malformed fields and validates source and excerpt hashes separately from identity", () => {
  const ledger = sampleLedger();
  assert.deepEqual(EvidenceLedgerSchema.parse(ledger), ledger);
  for (const input of [
    { ...ledger, method: "model-generated" },
    { ...ledger, ready: true },
    { ...ledger, evidence: null },
    { ...ledger, evidence: [{ ...ledger.evidence[0], confidence: NaN }] },
    { ...ledger, evidence: [{ ...ledger.evidence[0], confidence: 1.01 }] },
    { ...ledger, evidence: [{ ...ledger.evidence[0], protectionReason: "" }] },
    { ...ledger, evidence: [{ ...ledger.evidence[0], hash: `sha256:${"0".repeat(64)}` }] },
    { ...ledger, evidence: [{ ...ledger.evidence[0], id: "evidence:source:0:9:code" }] },
    { ...ledger, warnings: [{ code: "ignored", severity: "warning", message: "unsupported", source: { artifactId: "source", range: ledger.evidence[0]?.range } }] },
  ]) {
    assert.equal(EvidenceLedgerSchema.safeParse(input).success, false);
  }
  const wrongSource = structuredClone(ledger);
  const source = wrongSource.intake.sources[0];
  assert.ok(source);
  source.artifact.hash = `sha256:${"0".repeat(64)}`;
  assert.throws(() => EvidenceLedgerSchema.parse(wrongSource), /Hash must match/);
  const alteredEvidence = structuredClone(ledger);
  const span = alteredEvidence.evidence[0];
  assert.ok(span);
  span.content = "ERROR xyz";
  span.hash = independentHash(Buffer.from(span.content));
  assert.deepEqual(EvidenceSpanSchema.parse(span), span, "A valid excerpt hash and occurrence ID cannot prove source position.");
  assert.throws(() => EvidenceLedgerSchema.parse(alteredEvidence), /original source/);
});

test("plausible UTF-8 lengths and self-consistent IDs cannot bypass exact coordinate validation", () => {
  const wrongBytes = sampleLedger();
  const span = wrongBytes.evidence[0];
  assert.ok(span);
  span.range.utf8.start += 1;
  span.range.utf8.end += 1;
  assert.deepEqual(EvidenceSpanSchema.parse(span), span);
  assert.throws(() => EvidenceLedgerSchema.parse(wrongBytes), /byte offsets do not match/);
  const outside = sampleLedger();
  const outOfBounds = outside.evidence[0];
  assert.ok(outOfBounds);
  outOfBounds.range = { utf16: { start: 100, end: 109 }, utf8: { start: 100, end: 109 } };
  updateIdentity(outside, 0);
  assert.deepEqual(EvidenceSpanSchema.parse(outOfBounds), outOfBounds);
  assert.throws(() => EvidenceLedgerSchema.parse(outside), /exceeds the source length/);
});

test("ledger source verification rejects surrogate splits even when local excerpt lengths/hash/ID all agree", () => {
  const result = extractEvidence(intakeOf([{ id: "unicode", content: "A\u{1f600}abc" }]));
  const span = {
    id: "evidence:unicode:2:4:code",
    artifactId: "unicode",
    range: { utf16: { start: 2, end: 4 }, utf8: { start: 2, end: 4 } },
    category: "code",
    content: "ab",
    confidence: 0.5,
    protectionReason: "Synthetic malformed reference.",
    hash: independentHash(Buffer.from("ab")),
  };
  const validated = EvidenceSpanSchema.parse(span);
  result.evidence = [validated];
  result.ranking = [{ evidenceId: span.id, priority: 50, reason: "Synthetic priority." }];
  result.warnings = result.warnings.filter((warning) => warning.code !== "no-recognized-evidence");
  assert.throws(() => EvidenceLedgerSchema.parse(result), /surrogate pair/);
});

test("missing sources, duplicate occurrences, reordered ledgers and missing or dangling priorities are errors", () => {
  const missing = sampleLedger();
  const span = missing.evidence[0];
  assert.ok(span);
  span.artifactId = "missing";
  updateIdentity(missing, 0);
  assert.throws(() => EvidenceLedgerSchema.parse(missing), /missing original source/);
  const duplicate = sampleLedger();
  const first = duplicate.evidence[0];
  const rank = duplicate.ranking[0];
  assert.ok(first && rank);
  duplicate.evidence.splice(1, 0, structuredClone(first));
  duplicate.ranking.splice(1, 0, structuredClone(rank));
  assert.throws(() => EvidenceLedgerSchema.parse(duplicate), /Duplicate occurrence/);
  const reordered = sampleLedger();
  reordered.evidence.reverse();
  reordered.ranking.reverse();
  assert.throws(() => EvidenceLedgerSchema.parse(reordered), /source order/);
  const incompleteRanking = sampleLedger();
  incompleteRanking.ranking.pop();
  assert.throws(() => EvidenceLedgerSchema.parse(incompleteRanking), /every protected occurrence/);
  const dangling = sampleLedger();
  const danglingRank = dangling.ranking[0];
  assert.ok(danglingRank);
  danglingRank.evidenceId = "evidence:missing:0:1:code";
  assert.throws(() => EvidenceLedgerSchema.parse(dangling), /corresponding evidence ID/);
});

test("warning source/range references are checked and uncertainty cannot be silently removed", () => {
  const baseline = extractEvidence(intakeOf([{ id: "plain", content: "Synthetic prose." }]));
  assert.equal(baseline.warnings.length, 2);
  for (const code of ["unclassified-source", "no-recognized-evidence"]) {
    const result = structuredClone(baseline);
    result.warnings = result.warnings.filter((warning) => warning.code !== code);
    assert.throws(() => EvidenceLedgerSchema.parse(result), /explicit|unclassified-source/);
  }
  const missing = structuredClone(baseline);
  const warning = missing.warnings[0];
  assert.ok(warning);
  warning.source.artifactId = "missing";
  assert.throws(() => EvidenceLedgerSchema.parse(missing), /missing original source/);
  const outside = structuredClone(baseline);
  const badRange = outside.warnings[0];
  assert.ok(badRange);
  badRange.source.range = { utf16: { start: 0, end: 100 }, utf8: { start: 0, end: 100 } };
  assert.throws(() => EvidenceLedgerSchema.parse(outside), /exceeds the source length/);
  const wrongBytes = structuredClone(baseline);
  const wrongWarning = wrongBytes.warnings[0];
  assert.ok(wrongWarning);
  wrongWarning.source.range.utf8.start += 1;
  assert.throws(() => EvidenceLedgerSchema.parse(wrongBytes), /byte offsets/);
  const duplicate = structuredClone(baseline);
  const repeated = duplicate.warnings[0];
  assert.ok(repeated);
  duplicate.warnings.push(repeated);
  assert.throws(() => EvidenceLedgerSchema.parse(duplicate), /Duplicate extraction warning/);
});

test("independently supplied originals detect a fully rehashed/re-extracted forgery or a missing/reordered source", () => {
  const original = intakeOf([{ id: "a", content: "ERROR abc\n" }, { id: "b", content: "ERROR def\n" }]);
  const result = extractEvidence(original);
  assert.deepEqual(validateEvidenceLedger(original, JSON.parse(JSON.stringify(result))), result);
  const forged = extractEvidence(intakeOf([{ id: "a", content: "ERROR xyz\n" }, { id: "b", content: "ERROR def\n" }]));
  assert.deepEqual(EvidenceLedgerSchema.parse(forged), forged);
  assert.throws(() => validateEvidenceLedger(original, forged), SourceError);
  const missing = extractEvidence(intakeOf([{ id: "a", content: "ERROR abc\n" }]));
  assert.throws(() => validateEvidenceLedger(original, missing), /source count/);
  const reversed = extractEvidence({ ...original, sources: [...original.sources].reverse() });
  assert.throws(() => validateEvidenceLedger(original, reversed), /independently supplied original source/);
  const alteredLocator = structuredClone(result);
  const source = alteredLocator.intake.sources[0];
  assert.ok(source);
  source.artifact.metadata.path = "different-synthetic-locator";
  assert.throws(() => validateEvidenceLedger(original, alteredLocator), /independently supplied original source/);
});

test("extraction preflights original-content bounds, rejects malformed intake, and never repairs references", () => {
  const input = intakeOf([{ id: "source", content: "ERROR abc\n" }]);
  const source = input.sources[0];
  assert.ok(source);
  for (const bad of [
    null,
    { ...input, sources: [] },
    { ...input, sources: [source, source] },
    { ...input, sources: Array.from({ length: INTAKE_LIMITS.maxSources + 1 }, () => source) },
    { ...input, request: "x".repeat(INTAKE_LIMITS.maxRequestBytes + 1) },
    { ...input, sources: [{ ...source, artifact: { ...source.artifact, content: "\ud800" } }] },
    { ...input, sources: [{ ...source, artifact: { ...source.artifact, content: "x".repeat(INTAKE_LIMITS.maxSourceBytes + 1) } }] },
    { ...input, sources: [{ ...source, artifact: { ...source.artifact, content: "\u{1f600}".repeat(INTAKE_LIMITS.maxSourceBytes / 4 + 1) } }] },
    { ...input, sources: Array.from({ length: 5 }, (_, position) => ({
      ...source, artifact: { ...source.artifact, id: `s-${position}`, content: "x".repeat(INTAKE_LIMITS.maxSourceBytes) },
    })) },
  ]) {
    assert.equal(ExtractionInputSchema.safeParse(bad).success, false);
  }
  const stale = structuredClone(input);
  const staleSource = stale.sources[0];
  assert.ok(staleSource);
  staleSource.artifact.content = "ERROR xyz\n";
  assert.throws(() => extractEvidence(stale), ContractError);
});

test("ledger bounds fail before expensive nested hashing or source/range validation", () => {
  const ledger = sampleLedger();
  assert.throws(() => EvidenceLedgerSchema.parse({
    ...ledger, evidence: Array.from({ length: EVIDENCE_LIMITS.maxSpans + 1 }, () => null),
  }), /exceeds its limit/);
  assert.throws(() => EvidenceLedgerSchema.parse({
    ...ledger, warnings: Array.from({ length: EVIDENCE_LIMITS.maxWarnings + 1 }, () => null),
  }), /exceeds its limit/);
  assert.throws(() => EvidenceLedgerSchema.parse({
    ...ledger, ranking: Array.from({ length: EVIDENCE_LIMITS.maxSpans + 1 }, () => null),
  }), /exceeds its limit/);
  assert.throws(() => EvidenceLedgerSchema.parse({
    ...ledger, evidence: [{ content: "x".repeat(EVIDENCE_LIMITS.maxContentBytes + 1) }],
  }), /combined limit of 16 MiB/);
  assert.throws(() => EvidenceLedgerSchema.parse({
    ...ledger, evidence: [{ content: "\u{1f600}".repeat(EVIDENCE_LIMITS.maxContentBytes / 4 + 1) }],
  }), /combined limit of 16 MiB/);
});
