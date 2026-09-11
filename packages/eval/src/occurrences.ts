import { EvaluationError } from "./contracts.js";
import type { Citation } from "./protocol.js";
import type { SyntheticFixture } from "./fixtures.js";

export function occurrenceRange(text: string, quote: string, occurrence: number): { start: number; end: number } | null {
  let start = 0;
  for (let n = 0; n < occurrence; n += 1) {
    start = text.indexOf(quote, n === 0 ? 0 : start + quote.length);
    if (start === -1) return null;
  }
  return { start, end: start + quote.length };
}

export function oracleRange(fixture: SyntheticFixture, citation: Citation): { start: number; end: number; text: string } {
  const text = fixture.sources.find((source) => source.id === citation.sourceId)?.text;
  const range = text === undefined ? null : occurrenceRange(text, citation.quote, citation.occurrence);
  if (range === null || text === undefined) {
    throw new EvaluationError("invalid-fixture-oracle", "An independently authored oracle does not identify an exact bundled source occurrence.");
  }
  return { ...range, text };
}
