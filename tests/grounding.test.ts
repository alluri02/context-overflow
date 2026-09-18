import assert from "node:assert/strict";
import test from "node:test";
import { AnswerGroundingSchema, groundAnswer, occurrenceRange } from "@context-overflow/core";

const APPROVED = [
  "== tests ==",
  "not ok 101 - delimiter mismatch: expected '.'; actual ','",
  "FormatException: Input string was not in a correct format.",
  "   at Payments.Settlement.RateTable.Parse(String value)",
  "repeat marker",
  "repeat marker",
].join("\n");

function cite(quote: string, occurrence = 1, sourceId = "tests") {
  return JSON.stringify({ citations: [{ sourceId, quote, occurrence }] });
}

test("a claim quoting the approved context exactly is reported as grounded", () => {
  const result = groundAnswer(cite("FormatException: Input string was not in a correct format."), APPROVED);
  assert.equal(result.status, "grounded");
  assert.deepEqual(result.claims, { total: 1, supported: 1, unsupported: 0 });
  assert.deepEqual(result.unsupported, []);
  assert.match(result.statement, /All 1 cited claim\(s\) resolve/);
});

test("a claim quoting text the session was never shown is reported as ungrounded, not merely unscored", () => {
  const result = groundAnswer(cite("InvalidOperationException: the batch was already settled."), APPROVED);
  assert.equal(result.status, "ungrounded");
  assert.deepEqual(result.claims, { total: 1, supported: 0, unsupported: 1 });
  assert.equal(result.unsupported[0]?.reason, "absent-from-approved-context");
  assert.equal(result.unsupported[0]?.sourceId, "tests");
});

test("a real quote cited at an occurrence that does not exist is separated from an absent quote", () => {
  assert.equal(groundAnswer(cite("repeat marker", 2), APPROVED).status, "grounded");
  const tooFar = groundAnswer(cite("repeat marker", 3), APPROVED);
  assert.equal(tooFar.status, "ungrounded");
  assert.equal(tooFar.unsupported[0]?.reason, "occurrence-not-reached");
  assert.equal(tooFar.unsupported[0]?.occurrence, 3);
});

test("mixed claims report exact supported and unsupported counts rather than a single verdict", () => {
  const answer = JSON.stringify({
    status: "diagnosed",
    citations: [
      { sourceId: "tests", quote: "not ok 101 - delimiter mismatch: expected '.'; actual ','", occurrence: 1 },
      { sourceId: "tests", quote: "   at Payments.Settlement.RateTable.Parse(String value)", occurrence: 1 },
      { sourceId: "tests", quote: "a cause nobody recorded", occurrence: 1 },
    ],
  });
  const result = groundAnswer(answer, APPROVED);
  assert.equal(result.status, "ungrounded");
  assert.deepEqual(result.claims, { total: 3, supported: 2, unsupported: 1 });
  assert.equal(result.unsupported.length, 1);
  assert.match(result.statement, /1 of 3 cited claim\(s\) do not appear/);
});

test("answers that make no checkable claim abstain instead of being called grounded or ungrounded", () => {
  for (const [answer, status] of [
    ["The delimiter is wrong, obviously.", "unstructured"],
    ["{ not json", "unstructured"],
    [JSON.stringify({ status: "diagnosed" }), "unstructured"],
    [JSON.stringify({ citations: "not-a-list" }), "unstructured"],
    [JSON.stringify({ citations: [] }), "uncited"],
  ] as const) {
    const result = groundAnswer(answer, APPROVED);
    assert.equal(result.status, status, answer);
    assert.deepEqual(result.claims, { total: 0, supported: 0, unsupported: 0 });
  }
});

test("extra answer fields stay checkable, but a malformed citation is not silently ignored", () => {
  const extra = groundAnswer(JSON.stringify({
    status: "diagnosed", cause: "value-mismatch", confidence: 0.9,
    citations: [{ sourceId: "tests", quote: "repeat marker", occurrence: 1 }],
  }), APPROVED);
  assert.equal(extra.status, "grounded");
  const malformed = groundAnswer(JSON.stringify({
    citations: [{ sourceId: "tests", quote: "repeat marker" }],
  }), APPROVED);
  assert.equal(malformed.status, "unstructured");
});

test("a long unsupported quote is previewed, and the preview is never presented as the exact bytes", () => {
  const long = "z".repeat(400);
  const result = groundAnswer(cite(long), APPROVED);
  assert.equal(result.status, "ungrounded");
  const shown = result.unsupported[0]?.quotePreview ?? "";
  assert.equal(shown.length, 201);
  assert.ok(shown.endsWith("…"));
  assert.ok(!Object.hasOwn(result.unsupported[0] ?? {}, "quote"));
});

test("every grounding verdict satisfies the published contract and declares its own limits", () => {
  for (const answer of ["prose", JSON.stringify({ citations: [] }), cite("repeat marker"), cite("absent")]) {
    const parsed = AnswerGroundingSchema.parse(groundAnswer(answer, APPROVED));
    assert.equal(parsed.method, "answer-grounding-v1");
    assert.match(parsed.uncertainty, /not a correctness judgement/);
    assert.equal(parsed.claims.supported + parsed.claims.unsupported, parsed.claims.total);
    assert.equal(parsed.unsupported.length, parsed.claims.unsupported);
  }
});

test("occurrence lookup counts non-overlapping matches and refuses to wrap past the end", () => {
  assert.deepEqual(occurrenceRange("aaaa", "aa", 1), { start: 0, end: 2 });
  assert.deepEqual(occurrenceRange("aaaa", "aa", 2), { start: 2, end: 4 });
  assert.equal(occurrenceRange("aaaa", "aa", 3), null);
  assert.equal(occurrenceRange("", "a", 1), null);
});
