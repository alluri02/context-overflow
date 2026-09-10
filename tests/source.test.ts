import assert from "node:assert/strict";
import test from "node:test";
import {
  SourceError,
  SourceRangeSchema,
  createSourceIndex,
  decodeUtf8,
  evidenceIdFor,
  hashBytes,
  hashText,
  sliceSource,
  sourceRangeFor,
  validateEvidenceSpan,
} from "@context-overflow/core";
import { sampleArtifact, sampleEvidence } from "./helpers.ts";

test("SHA-256 matches the independent standard abc vector", () => {
  const expected = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(hashBytes(Buffer.from([0x61, 0x62, 0x63])), expected);
  assert.equal(hashText("abc"), expected);
  assert.equal(hashText(""), "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});

test("strict UTF-8 decoding preserves BOM, CRLF, LF, and Unicode bytes", () => {
  const text = "\ufeffA\r\n\u{1f600}\u00e9e\u0301\n";
  const original = Buffer.from(text, "utf8");
  assert.equal(decodeUtf8(original), text);
  assert.deepEqual(Buffer.from(decodeUtf8(original), "utf8"), original);
  assert.equal(hashText(decodeUtf8(original)), hashBytes(original));
});

test("invalid UTF-8 is rejected rather than replaced", () => {
  for (const bytes of [
    [0xff],
    [0xc3, 0x28],
    [0xc0, 0xaf],
    [0xed, 0xa0, 0x80],
    [0xf0, 0x9f],
    [0xff, 0xfe, 0x41, 0x00],
  ]) {
    assert.throws(() => decodeUtf8(new Uint8Array(bytes)), SourceError);
  }
});

test("hashes distinguish line endings, BOM, and Unicode normalization forms", () => {
  const variants = ["Error\n", "Error\r\n", "\ufeffError\n", "\u00e9", "e\u0301"];
  assert.equal(new Set(variants.map(hashText)).size, variants.length);
  assert.throws(() => hashText("\ud800"), /unpaired surrogates/);
  assert.throws(() => sourceRangeFor("\udfff", 0, 1), /unpaired surrogates/);
});

test("half-open source ranges map UTF-16 units to exact UTF-8 byte offsets", () => {
  const text = "A\r\n\u{1f600}\u00e9e\u0301Z";
  const boundaries = [
    [0, 0], [1, 1], [2, 2], [3, 3], [5, 7], [6, 9], [7, 10], [8, 12], [9, 13],
  ] as const;
  for (const [start, byteStart] of boundaries) {
    for (const [end, byteEnd] of boundaries) {
      if (end < start) {
        continue;
      }
      const range = sourceRangeFor(text, start, end);
      assert.deepEqual(range, {
        utf16: { start, end },
        utf8: { start: byteStart, end: byteEnd },
      });
      assert.equal(sliceSource(text, range), decodeUtf8(Buffer.from(text).subarray(byteStart, byteEnd)));
    }
  }
});

test("ranges reject invalid numbers, out-of-bounds endpoints, and split surrogate pairs", () => {
  const text = "A\u{1f600}Z";
  for (const [start, end] of [
    [-1, 1], [3, 1], [0, 5], [0.5, 1], [0, Infinity],
    [NaN, 1], [0, Number.MAX_SAFE_INTEGER + 1], [0, 2], [2, 3],
  ]) {
    assert.throws(() => sourceRangeFor(text, start ?? NaN, end ?? NaN));
  }
  assert.equal(SourceRangeSchema.safeParse({
    utf16: { start: 2, end: 1 },
    utf8: { start: 2, end: 1 },
  }).success, false);
});

test("source slicing rejects byte offsets that have plausible lengths but wrong provenance", () => {
  const text = "A\u{1f600}Z";
  assert.throws(() => sliceSource(text, {
    utf16: { start: 1, end: 3 },
    utf8: { start: 2, end: 6 },
  }), /byte offsets do not match/);
  assert.equal(sliceSource("", sourceRangeFor("", 0, 0)), "");
});

test("identical content occurrences and overlapping categories keep separate identities", () => {
  const source = sampleArtifact();
  const first = sampleEvidence(source, 0, 5);
  const second = sampleEvidence(source, 6, 11);
  assert.equal(first.hash, second.hash);
  assert.notEqual(first.id, second.id);
  assert.notEqual(first.id, evidenceIdFor("source-b", first.range, first.category));
  assert.notEqual(first.id, evidenceIdFor(source.id, first.range, "exception-type"));
  assert.deepEqual(validateEvidenceSpan(source, first), first);
  assert.deepEqual(validateEvidenceSpan(source, second), second);
  assert.throws(() => evidenceIdFor("invalid source", first.range, first.category));
});

test("evidence validation checks the original artifact, not only a self-consistent content hash", () => {
  const source = sampleArtifact();
  const span = sampleEvidence(source, 0, 5);
  assert.throws(() => validateEvidenceSpan(sampleArtifact("Other\nError\n"), span), /original source/);
  assert.throws(() => validateEvidenceSpan(sampleArtifact(source.content, "source-b"), span), /artifact ID/);
  const outside = sourceRangeFor("X".repeat(30), 20, 25);
  assert.throws(() => validateEvidenceSpan(source, {
    ...span,
    id: evidenceIdFor(source.id, outside, span.category),
    range: outside,
  }), /exceeds the source length/);
});

test("indexed ranges match independently authored UTF-16/UTF-8 boundaries including BOM and surrogate pairs", () => {
  const text = "\ufeffA\r\n\u{1f600}\u00e9e\u0301\0Z";
  const boundaries = [[0, 0], [1, 3], [2, 4], [3, 5], [4, 6], [6, 10], [7, 12], [8, 13], [9, 15], [10, 16], [11, 17]] as const;
  const index = createSourceIndex(text);
  assert.equal(index.content, text);
  assert.equal(index.byteLength, 17);
  assert.ok(Object.isFrozen(index));
  for (const [start, byteStart] of boundaries) {
    for (const [end, byteEnd] of boundaries) {
      if (end < start) {
        continue;
      }
      const range = { utf16: { start, end }, utf8: { start: byteStart, end: byteEnd } };
      assert.deepEqual(index.rangeFor(start, end), range);
      assert.deepEqual(index.rangeFor(start, end), sourceRangeFor(text, start, end));
      assert.equal(index.slice(range), Buffer.from(text).subarray(byteStart, byteEnd).toString("utf8"));
    }
  }
  for (const [start, end] of [[0, 5], [5, 6], [-1, 1], [3, 2], [0, 12], [0.5, 2], [0, Infinity]] as const) {
    assert.throws(() => index.rangeFor(start, end));
  }
  assert.throws(() => index.slice({ utf16: { start: 4, end: 6 }, utf8: { start: 7, end: 11 } }), /byte offsets/);
  assert.throws(() => createSourceIndex("\ud800"), /unpaired surrogates/);
  assert.equal(createSourceIndex("").slice({ utf16: { start: 0, end: 0 }, utf8: { start: 0, end: 0 } }), "");
});
