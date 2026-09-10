import assert from "node:assert/strict";
import test from "node:test";
import {
  TokenChangeSchema,
  TokenizerDescriptorSchema,
  countTokens,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import type { Tokenizer } from "@context-overflow/core";
import { sampleTokenChange } from "./helpers.ts";

test("default counting is deterministic and explicitly labeled as an estimate", () => {
  const cases = [["", 0], ["a", 1], ["abcd", 1], ["abcde", 2], ["\u{1f600}", 1], ["e\u0301", 1]] as const;
  for (const [text, expected] of cases) {
    const result = countTokens(text, utf8EstimateTokenizer);
    assert.equal(result.count, expected);
    assert.equal(result.tokenizer.method, "estimate");
    assert.equal(result.tokenizer.modelFamily, "unspecified");
    assert.ok(result.tokenizer.limitations.length > 0);
    assert.deepEqual(countTokens(text, utf8EstimateTokenizer), result);
  }
});

test("the counting adapter is replaceable without changing callers or losing provenance", () => {
  const adapter: Tokenizer = {
    descriptor: {
      name: "test-only-codepoint-counter",
      version: "1",
      method: "exact",
      modelFamily: "test-only-fixture",
      limitations: ["Contract test adapter, not a real model tokenizer."],
    },
    countTokens: (content) => Array.from(content).length,
  };
  const result = countTokens("A\u{1f600}B", adapter);
  assert.equal(result.count, 3);
  assert.deepEqual(result.tokenizer, adapter.descriptor);
});

test("invalid counts and adapter failures propagate instead of becoming successful estimates", () => {
  for (const count of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => countTokens("abc", {
      descriptor: utf8EstimateTokenizer.descriptor,
      countTokens: () => count,
    }));
  }
  const failure = new Error("Synthetic tokenizer unavailable");
  assert.throws(() => countTokens("abc", {
    descriptor: utf8EstimateTokenizer.descriptor,
    countTokens() { throw failure; },
  }), (error) => error === failure);
  assert.throws(() => countTokens("\ud800", utf8EstimateTokenizer), /unpaired surrogates/);
});

test("estimates require limitations and changes require comparable counts and honest arithmetic", () => {
  assert.equal(TokenizerDescriptorSchema.safeParse({
    ...utf8EstimateTokenizer.descriptor,
    limitations: [],
  }).success, false);
  const change = sampleTokenChange("12345678", "1234");
  assert.equal(change.delta, -1);
  assert.deepEqual(TokenChangeSchema.parse(change), change);
  assert.equal(TokenChangeSchema.safeParse({ ...change, delta: 1 }).success, false);
  assert.equal(TokenChangeSchema.safeParse({
    ...change,
    after: {
      ...change.after,
      tokenizer: { ...change.after.tokenizer, version: "2" },
    },
  }).success, false);
});
