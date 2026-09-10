import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  IntakeOutputSchema,
  countTokens,
  createArtifact,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import type { ArtifactType, EvidenceCategory, EvidenceSpan, ExtractionWarning, IntakeOutput, Intent } from "@context-overflow/core";
import { classifyArtifact, classifyIntent } from "@context-overflow/classifiers";

export interface ExpectedOccurrence {
  category: EvidenceCategory;
  content: string;
  occurrence?: number;
}

export interface ExtractionFixture {
  id: string;
  type: ArtifactType;
  content: string;
  expected: ExpectedOccurrence[];
  warnings?: ExtractionWarning["code"][];
}

export function intakeOf(inputs: readonly { id: string; content: string }[], intent?: Intent): IntakeOutput {
  return IntakeOutputSchema.parse({
    schemaVersion: 1,
    request: null,
    intent: classifyIntent(null, intent),
    sources: inputs.map(({ id, content }) => {
      const classification = classifyArtifact(content);
      return {
        artifact: createArtifact({
          id, content, type: classification.type, name: "synthetic",
          timestamp: null, metadata: { synthetic: true },
        }),
        classification,
        tokenCount: countTokens(content, utf8EstimateTokenizer),
      };
    }),
  });
}

export function independentHash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function assertOriginalProvenance(source: string, span: EvidenceSpan): void {
  const bytes = Buffer.from(source, "utf8");
  assert.ok(span.range.utf16.start >= 0 && span.range.utf16.end <= source.length);
  assert.ok(span.range.utf8.start >= 0 && span.range.utf8.end <= bytes.length);
  assert.equal(source.slice(span.range.utf16.start, span.range.utf16.end), span.content);
  const original = bytes.subarray(span.range.utf8.start, span.range.utf8.end);
  assert.deepEqual(original, Buffer.from(span.content, "utf8"));
  assert.equal(span.hash, independentHash(original));
  assert.equal(span.range.utf8.start, Buffer.byteLength(source.slice(0, span.range.utf16.start), "utf8"));
  assert.equal(span.range.utf8.end, Buffer.byteLength(source.slice(0, span.range.utf16.end), "utf8"));
}

export function assertOracle(source: string, spans: readonly EvidenceSpan[], expected: readonly ExpectedOccurrence[]): void {
  assert.equal(spans.length, expected.length, JSON.stringify(spans.map(({ category, content }) => ({ category, content })), null, 2));
  const found = new Set<string>();
  for (const item of expected) {
    let start = -1;
    // The authored text and occurrence ordinal, not extractor output or a core range
    // helper, locate the oracle in the original fixture.
    for (let occurrence = 0; occurrence < (item.occurrence ?? 1); occurrence += 1) {
      start = source.indexOf(item.content, start + 1);
      assert.notEqual(start, -1, `Invalid authored oracle: ${JSON.stringify(item)}`);
    }
    const end = start + item.content.length;
    const span = spans.find((value) => value.category === item.category
      && value.range.utf16.start === start && value.range.utf16.end === end);
    assert.ok(span, `Missing authored occurrence: ${JSON.stringify(item)} at ${start}:${end}`);
    assert.equal(span.content, item.content);
    assert.ok(!found.has(span.id), "Oracle entries must identify distinct occurrences.");
    found.add(span.id);
    assertOriginalProvenance(source, span);
  }
}
