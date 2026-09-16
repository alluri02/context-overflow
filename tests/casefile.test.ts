import assert from "node:assert/strict";
import test from "node:test";
import {
  CaseFileError, CaseFileSchema, caseFileReplayPrompt, diffCaseFiles, digestBody, exportCaseFile,
  readCaseFile, recheckEvidenceClasses, renderDiff, renderIssueBody, verifyCaseFile,
} from "@context-overflow/casefile";
import type { CaseFile } from "@context-overflow/casefile";
import { prepareContext } from "@context-overflow/reducer";
import { startReview } from "@context-overflow/review";
import { hashText } from "@context-overflow/core";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryReviewStore } from "./review-helpers.ts";

const FAILING = [
  "TAP version 13",
  ...Array.from({ length: 40 }, (_, index) => `ok ${index + 1} - routine case ${index + 1}`),
  "not ok 41 - settlement: parses the rate table",
  "",
].join("\n");

const TRACE = [
  "System.FormatException: bad input",
  "   at Payments.RateTable.Parse(String raw) in /src/RateTable.cs:line 87",
  "Command: dotnet run --project src/Payments",
  "",
].join("\n");

async function caseFileFor(sources: readonly { id: string; content: string }[], producedAt = "2026-02-11T04:00:00.000Z"): Promise<CaseFile> {
  const store = new MemoryReviewStore();
  const prepared = await prepareContext(intakeOf(sources, "diagnose"), store);
  await startReview(store, prepared.caseHandle);
  return exportCaseFile(store, prepared.caseHandle, { producedAt });
}

test("an exported case file carries verifiable evidence, omissions and identity", async () => {
  const file = await caseFileFor([{ id: "tests", content: FAILING }]);
  assert.deepEqual(CaseFileSchema.parse(file), file);
  assert.equal(file.kind, "context-overflow-case-file");
  assert.equal(file.method, "case-file-v1");
  assert.equal(file.sufficiencyV2.mode, "shadow");
  assert.equal(file.sufficiencyV2.enforcementAuthority, "v1");
  assert.equal(file.sufficiencyV2.raw.phase, "raw");
  assert.equal(file.sufficiencyV2.prepared?.phase, "prepared");
  assert.equal(file.bodyDigest.startsWith("sha256:"), true);
  assert.ok(file.evidence.length > 0);
  assert.ok(file.omissions.length > 0, "a recognized repetitive source must produce retrievable omissions");
  assert.equal(file.sources.length, 1);
  assert.equal(file.sources[0]?.evidenceCount, file.evidence.length);
  for (const entry of file.evidence) {
    assert.equal(hashText(entry.content), entry.hash);
    assert.equal(entry.id, `evidence:${entry.sourceId}:${entry.range.utf16.start}:${entry.range.utf16.end}:${entry.category}`);
  }
  const verified = verifyCaseFile(file);
  assert.equal(verified.checks.length, 11);
  assert.ok(verified.checks.every((check) => check.passed));
  assert.ok(recheckEvidenceClasses(file).every((entry) => entry.agrees));
});

test("a case file round-trips through JSON bytes and rejects anything that is not one", async () => {
  const file = await caseFileFor([{ id: "tests", content: FAILING }]);
  const bytes = Buffer.from(JSON.stringify(file), "utf8");
  assert.deepEqual(readCaseFile(bytes), file);
  assert.throws(() => readCaseFile(Buffer.from("{ not json", "utf8")), CaseFileError);
  assert.throws(() => readCaseFile(Buffer.from(JSON.stringify({ kind: "something-else" }), "utf8")), CaseFileError);
});

test("every tampered field fails closed instead of returning a partial case", async () => {
  const file = await caseFileFor([{ id: "tests", content: FAILING }]);
  const first = file.evidence[0];
  assert.ok(first);
  const reseal = (next: CaseFile): CaseFile => {
    const { bodyDigest: _digest, ...body } = next;
    return { ...next, bodyDigest: digestBody(body) };
  };

  const flippedDigest = { ...file, bodyDigest: hashText("not this case") };
  assert.throws(() => verifyCaseFile(flippedDigest), /body-digest/);

  const rewritten = structuredClone(file);
  rewritten.evidence[0] = { ...first, content: `${first.content} tampered` };
  assert.throws(() => verifyCaseFile(reseal(rewritten)), /evidence-hashes|invalid context-overflow case file|not a valid/);

  const relabeled = structuredClone(file);
  relabeled.evidence[0] = { ...first, sourceId: "absent" };
  assert.throws(() => verifyCaseFile(reseal(relabeled)), /evidence-identity|source-membership/);

  const inflated = structuredClone(file);
  inflated.sufficiency = { ...file.sufficiency, percent: 100 };
  assert.throws(() => verifyCaseFile(reseal(inflated)), /not a valid context-overflow case file|sufficiency-arithmetic/);

  const forgedGate = structuredClone(file);
  forgedGate.gate = { ...file.gate, statement: "Evidence sufficiency: 100% — trust me." };
  assert.throws(() => verifyCaseFile(reseal(forgedGate)), /gate-consistency/);

  const forgedReplay = structuredClone(file);
  forgedReplay.replayPromptHash = hashText("a different prompt");
  assert.throws(() => verifyCaseFile(reseal(forgedReplay)), /replay-digest/);

  const duplicated = structuredClone(file);
  duplicated.evidence = [...file.evidence, first];
  assert.throws(() => verifyCaseFile(reseal(duplicated)), /evidence-identity|source-membership/);
});

test("the replay prompt is deterministic, bounded, and states its own rules and identity", async () => {
  const file = await caseFileFor([{ id: "tests", content: FAILING }]);
  const prompt = caseFileReplayPrompt(file);
  assert.equal(caseFileReplayPrompt(file), prompt);
  assert.equal(hashText(prompt), file.replayPromptHash);
  assert.match(prompt, /Answer only from the evidence recorded below/);
  assert.match(prompt, /Cite the exact evidence ID for every causal claim/);
  assert.match(prompt, /Evidence sufficiency: \d+%/);
  assert.match(prompt, new RegExp(file.binding.caseHandle));
  assert.match(prompt, new RegExp(file.binding.payloadDigest));
  for (const omission of file.omissions) {
    assert.ok(prompt.includes(omission.retrievalHandle), omission.transformationId);
  }
});

test("a diff explains what supplying the named artifact changed", async () => {
  const before = await caseFileFor([{ id: "tests", content: FAILING }]);
  const after = await caseFileFor([
    { id: "tests", content: FAILING },
    { id: "trace", content: TRACE },
  ]);
  const diff = diffCaseFiles(before, after);
  assert.equal(diff.from.percent, before.sufficiency.percent);
  assert.equal(diff.to.percent, after.sufficiency.percent);
  assert.equal(diff.sufficiencyDelta, after.sufficiency.percent - before.sufficiency.percent);
  assert.deepEqual(diff.addedSources, ["trace"]);
  assert.deepEqual(diff.removedSources, []);
  assert.ok(diff.addedEvidence > 0);
  assert.equal(diff.evidenceChanged, true);
  assert.match(renderDiff(diff), /Case file diff: \d+%/);
});

test("the rendered issue body carries the score, the gaps and the verification commands", async () => {
  const file = await caseFileFor([{ id: "tests", content: FAILING }]);
  const body = renderIssueBody(file, { attachmentName: "batch.case.json" });
  assert.match(body, /## Evidence sufficiency: \d+% \((insufficient|partial|sufficient)\)/);
  assert.match(body, /\| Required evidence \| Status \| Weight \| Finding \|/);
  assert.match(body, /context-overflow casefile verify batch\.case\.json/);
  assert.match(body, /context-overflow casefile replay batch\.case\.json/);
  assert.ok(body.includes(file.bodyDigest));
  assert.ok(body.includes(file.binding.caseHandle));
  assert.ok(!body.includes("\u0000"), "issue bodies must not carry raw control characters");
});

test("an identical case produces an identical evidence digest, while review identity stays distinct", async () => {
  const left = await caseFileFor([{ id: "tests", content: FAILING }]);
  const right = await caseFileFor([{ id: "tests", content: FAILING }]);
  assert.equal(left.evidenceDigest, right.evidenceDigest);
  assert.notEqual(left.binding.generation, right.binding.generation);
  assert.notEqual(left.bodyDigest, right.bodyDigest);
  const other = await caseFileFor([{ id: "tests", content: `${FAILING}ERROR later\n` }]);
  assert.notEqual(other.evidenceDigest, left.evidenceDigest);
  assert.notEqual(other.bodyDigest, left.bodyDigest);
});
