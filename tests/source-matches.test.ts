import assert from "node:assert/strict";
import test from "node:test";
import { createSourceIndex, deriveSourceMatches, evidenceIdFor, hashText, withExactContentMatches } from "@context-overflow/core";

function pathSpan(content: string, artifactId = "log") {
  const index = createSourceIndex(content);
  const range = index.rangeFor(0, content.length);
  return { id: evidenceIdFor(artifactId, range, "path"), artifactId, range, content, category: "path" as const, confidence: 0.9, protectionReason: "test", hash: hashText(content) };
}

test("CQ-01 reports a unique exact configured source match", () => {
  const report = deriveSourceMatches([pathSpan("C:\\repo\\src\\app.ts")], [{ id: "app", name: "src/app.ts" }]);
  assert.equal(report.status, "unique");
  assert.deepEqual(report.matches[0]?.sourceIds, ["app"]);
  assert.equal(report.filesystemLookup, false);
  assert.equal(report.fuzzyMatching, false);
  assert.deepEqual(report.coverage, { totalPathEvidence: 1, observedPathEvidence: 1, truncated: false });
  assert.deepEqual(report.exactContentCoverage, { totalExactContentMatches: 0, observedExactContentMatches: 0, truncated: false });
});

test("CQ-01 reports ambiguity and leaves unmatched paths explicit", () => {
  const report = deriveSourceMatches([pathSpan("src/app.ts"), pathSpan("missing.ts", "other")], [
    { id: "one", name: "src/app.ts" }, { id: "two", name: "app.ts" },
  ]);
  assert.equal(report.status, "ambiguous");
  assert.deepEqual(report.matches[0]?.sourceIds, ["one", "two"]);
  assert.equal(report.unmatchedEvidenceIds.length, 1);
  assert.deepEqual(report.coverage, { totalPathEvidence: 2, observedPathEvidence: 2, truncated: false });
  assert.deepEqual(report.exactContentCoverage, { totalExactContentMatches: 0, observedExactContentMatches: 0, truncated: false });
});

test("CQ-01 bounds long path reports without rejecting valid input", () => {
  const report = deriveSourceMatches(
    Array.from({ length: 200 }, (_, index) => pathSpan(`missing-${index}.ts`, `log-${index}`)),
    [],
  );
  assert.equal(report.status, "none");
  assert.equal(report.matches.length, 0);
  assert.equal(report.unmatchedEvidenceIds.length, 64);
  assert.deepEqual(report.coverage, { totalPathEvidence: 200, observedPathEvidence: 64, truncated: true });
});

test("CQ-01 exact content matches update status without filesystem lookup", () => {
  const report = withExactContentMatches(
    deriveSourceMatches([], [{ id: "source", name: "source.ts" }]),
    ["const value = 1;"],
    [{ id: "source", content: "const value = 1;" }],
  );
  assert.equal(report.status, "unique");
  assert.equal(report.exactContentMatches[0]?.sourceId, "source");
  assert.equal(report.filesystemLookup, false);
});

test("CQ-01 bounds many exact content associations without rejecting input", () => {
  const sources = Array.from({ length: 40 }, (_, index) => ({ id: `source-${index}`, content: "same source" }));
  const report = withExactContentMatches(
    deriveSourceMatches([], sources.map(({ id }) => ({ id, name: `${id}.ts` }))),
    ["same source"],
    sources,
  );
  assert.equal(report.status, "ambiguous");
  assert.equal(report.exactContentMatches.length, 32);
  assert.deepEqual(report.exactContentCoverage, { totalExactContentMatches: 40, observedExactContentMatches: 32, truncated: true });
});