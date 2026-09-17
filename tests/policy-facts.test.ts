import assert from "node:assert/strict";
import test from "node:test";
import { deriveModelFitFacts, deriveReductionFacts, deriveRepetitionCandidates, utf8EstimateTokenizer, countTokens, createSourceIndex, hashText, evidenceIdFor } from "@context-overflow/core";

test("CQ-05 reports measured profitability and preserves advisory budget semantics", () => {
  const before = "x\n".repeat(10);
  const after = "x\n";
  const change = { before: countTokens(before, utf8EstimateTokenizer), after: countTokens(after, utf8EstimateTokenizer), delta: countTokens(after, utf8EstimateTokenizer).count - countTokens(before, utf8EstimateTokenizer).count };
  const facts = deriveReductionFacts(before, after, change, [], 10);
  assert.equal(facts.profitable, true);
  assert.equal(facts.action, "prepare-selected");
  assert.equal(facts.budgetPolicy, "satisfied");
  assert.equal(facts.scopeKind, "whole-intake");
});

test("CQ-05 accepts exact measured source bytes and reports scoped split policy", () => {
  const change = { before: countTokens("one", utf8EstimateTokenizer), after: countTokens("one", utf8EstimateTokenizer), delta: 0 };
  const facts = deriveReductionFacts(6, "one", change, [], 2, { scopeKind: "explicit-source-range" });
  assert.equal(facts.originalBytes, 6);
  assert.equal(facts.scopeKind, "explicit-source-range");
  assert.equal(facts.budgetPolicy, "split-required");
  assert.equal(facts.action, "request-split");
});

test("CQ-04 reports protected repeated intervals as non-foldable candidates", () => {
  const content = "same\nsame\n";
  const index = createSourceIndex(content);
  const range = index.rangeFor(5, 9);
  const evidence = [{ id: evidenceIdFor("source", range, "path"), artifactId: "source", range, content: "same", category: "path" as const, confidence: 1, protectionReason: "test", hash: hashText("same") }];
  const facts = deriveRepetitionCandidates([{ id: "source", content }], evidence);
  assert.equal(facts.candidates[0]?.foldable, false);
});

test("model-fit facts classify without selecting a model or routing", () => {
  const facts = deriveModelFitFacts("Extract the IDs from this snippet and return only JSON.");
  assert.equal(facts.exactOperation, true);
  assert.deepEqual(facts.eligibleModelIds, []);
  assert.equal(facts.automaticRouting, false);
});