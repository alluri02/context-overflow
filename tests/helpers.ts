import {
  EvidenceSpanSchema,
  countTokens,
  createArtifact,
  evidenceIdFor,
  hashText,
  sourceRangeFor,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import type { Artifact, EvidenceSpan, TokenChange } from "@context-overflow/core";

export function sampleArtifact(content = "Error\nError\n", id = "source-a"): Artifact {
  return createArtifact({
    id,
    type: "unknown",
    name: "synthetic.log",
    content,
    timestamp: null,
    metadata: { synthetic: true },
  });
}

export function sampleEvidence(source: Artifact, start: number, end: number): EvidenceSpan {
  const range = sourceRangeFor(source.content, start, end);
  const content = source.content.slice(start, end);
  return EvidenceSpanSchema.parse({
    id: evidenceIdFor(source.id, range, "error-message"),
    artifactId: source.id,
    range,
    content,
    category: "error-message",
    confidence: 1,
    protectionReason: "Synthetic contract fixture; no extractor is running.",
    hash: hashText(content),
  });
}

export function sampleTokenChange(before: string, after: string): TokenChange {
  const beforeCount = countTokens(before, utf8EstimateTokenizer);
  const afterCount = countTokens(after, utf8EstimateTokenizer);
  return {
    before: beforeCount,
    after: afterCount,
    delta: afterCount.count - beforeCount.count,
  };
}
