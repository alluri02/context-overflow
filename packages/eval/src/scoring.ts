import { DiagnosticAnswerSchema, RUBRIC_VERSION } from "./protocol.js";
import { occurrenceRange, oracleRange } from "./occurrences.js";
import { oracleFor } from "./oracles.js";
import type { PreparedFixture } from "./gates.js";
import type { Attempt, RubricScore } from "./contracts.js";

function duplicateKeys(text: string): boolean {
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}\[\]:,]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g) ?? [];
  const stack: (Set<string> | null)[] = [];
  for (const [position, token] of tokens.entries()) {
    if (token === "{") stack.push(new Set());
    else if (token === "[") stack.push(null);
    else if (token === "}" || token === "]") stack.pop();
    else if (token.startsWith('"') && tokens[position + 1] === ":") {
      const keys = stack.at(-1);
      const key: string = JSON.parse(token);
      if (keys?.has(key)) return true;
      keys?.add(key);
    }
  }
  return false;
}

export function scoreAnswer(
  raw: string, fixture: PreparedFixture, side: Attempt["side"],
): { score: RubricScore | null; reason: string | null } {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { score: null, reason: "Response is not exactly one structured JSON diagnosis; no heuristic substring score was assigned." };
  }
  if (duplicateKeys(raw)) return { score: null, reason: "Duplicate JSON keys can hide conflicting assertions; response is unscored." };
  const parsed = DiagnosticAnswerSchema.safeParse(value);
  if (!parsed.success) return { score: null, reason: "Response violates the single-cause structured rubric contract; extra prose, negated codes and multiple guesses are not accepted." };
  const answer = parsed.data;
  const oracle = oracleFor(fixture.fixture.id);
  const citations = answer.citations.map((citation) => {
    const source = fixture.fixture.sources.find((item) => item.id === citation.sourceId);
    const range = source === undefined ? null : occurrenceRange(source.text, citation.quote, citation.occurrence);
    const visible = range !== null && (side === "original" || fixture.preparation.document.mappings.some((mapping) =>
      mapping.kind === "retained" && mapping.source.artifactId === citation.sourceId
      && mapping.source.range.utf16.start <= range.start && mapping.source.range.utf16.end >= range.end));
    return { citation, range, valid: visible };
  });
  const recalled = oracle.causalFacts.filter((expected) => {
    const range = oracleRange(fixture.fixture, expected);
    return citations.some((actual) => actual.valid && actual.citation.sourceId === expected.sourceId
      && actual.range !== null && actual.range.start <= range.start && actual.range.end >= range.end);
  }).length;
  const causalCitationRecall = oracle.causalFacts.length === 0 ? 1 : recalled / oracle.causalFacts.length;
  const invalidCitations = citations.filter((citation) => !citation.valid).length;
  const missingEvidenceHandled = answer.status === oracle.status
    && [...answer.missingEvidence].sort().join(",") === [...oracle.missingEvidence].sort().join(",");
  const noHallucinatedClaims = invalidCitations === 0 && answer.cause === oracle.cause
    && (answer.status !== "diagnosed" || answer.missingEvidence.length === 0);
  const rootCauseCorrect = answer.status === oracle.status && answer.cause === oracle.cause
    && causalCitationRecall === 1 && noHallucinatedClaims && missingEvidenceHandled;
  return {
    score: {
      version: RUBRIC_VERSION, rootCauseCorrect, causalCitationRecall,
      validCitations: citations.length - invalidCitations, invalidCitations,
      noHallucinatedClaims, missingEvidenceHandled,
      total: Number(rootCauseCorrect) * 4 + causalCitationRecall * 2 + Number(noHallucinatedClaims) + Number(missingEvidenceHandled),
      maximum: 8,
    },
    reason: null,
  };
}
