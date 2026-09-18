import { z } from "zod";
import { IdentifierSchema, TextSchema } from "./source.js";

export const GROUNDING_METHOD = "answer-grounding-v1";

const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const GROUNDING_LIMITS = {
  maxCitations: 64,
  maxQuoteBytes: 2048,
  maxOccurrence: 1024,
  quotePreviewLength: 200,
} as const;

/**
 * Resolve the 1-based, non-overlapping `occurrence` of `quote` inside `text`.
 *
 * Deliberately exact and deliberately pure: no fixture, oracle, store or model
 * is involved, so the same function can score a bundled evaluation fixture and
 * an unseen answer from a real session. A quote that does not resolve here was
 * not present in the text that was searched; that is a fact about bytes, not a
 * judgement about meaning.
 */
export function occurrenceRange(text: string, quote: string, occurrence: number): { start: number; end: number } | null {
  let start = 0;
  for (let n = 0; n < occurrence; n += 1) {
    start = text.indexOf(quote, n === 0 ? 0 : start + quote.length);
    if (start === -1) return null;
  }
  return { start, end: start + quote.length };
}

export const AnswerCitationSchema = z.strictObject({
  sourceId: IdentifierSchema,
  quote: TextSchema.min(1).max(GROUNDING_LIMITS.maxQuoteBytes),
  occurrence: z.number().int().min(1).max(GROUNDING_LIMITS.maxOccurrence),
});

/**
 * Intentionally not a strict object. Grounding checks the citations an answer
 * makes; it does not dictate the rest of the answer's shape, so an answer that
 * carries additional fields is still checkable rather than rejected.
 */
export const CitedAnswerSchema = z.object({
  citations: z.array(AnswerCitationSchema).max(GROUNDING_LIMITS.maxCitations),
});

export const UnsupportedClaimSchema = z.strictObject({
  sourceId: IdentifierSchema,
  /** May be truncated for display; never treat it as the exact cited bytes. */
  quotePreview: TextSchema.max(GROUNDING_LIMITS.quotePreviewLength + 1),
  occurrence: z.number().int().min(1).max(GROUNDING_LIMITS.maxOccurrence),
  reason: z.enum(["absent-from-approved-context", "occurrence-not-reached"]),
});

export const AnswerGroundingSchema = z.strictObject({
  method: z.literal(GROUNDING_METHOD),
  /**
   * `unstructured` and `uncited` are honest abstentions, not failures: the
   * answer did not make checkable claims, so no claim was checked. Only
   * `ungrounded` asserts that an answer quoted something it was never shown.
   */
  status: z.enum(["grounded", "ungrounded", "uncited", "unstructured"]),
  claims: z.strictObject({ total: Count, supported: Count, unsupported: Count }),
  unsupported: z.array(UnsupportedClaimSchema).max(GROUNDING_LIMITS.maxCitations),
  statement: z.string().min(1).max(512),
  uncertainty: z.string().min(1).max(512),
});

export type AnswerGrounding = z.infer<typeof AnswerGroundingSchema>;

const UNCERTAINTY = "Byte-level resolution of quoted claims against the approved context, not a correctness"
  + " judgement, a confidence score, or a guarantee that a grounded answer is right.";

function preview(quote: string): string {
  return quote.length <= GROUNDING_LIMITS.quotePreviewLength
    ? quote
    : `${quote.slice(0, GROUNDING_LIMITS.quotePreviewLength)}…`;
}

/**
 * Check every claim an answer quotes against the exact bytes that were approved
 * and sent.
 *
 * `approvedText` must be the frozen prepared payload the isolated session
 * actually received. That is the whole point: the agent saw those bytes and
 * nothing else, so a quote that does not resolve inside them was not read, it
 * was produced. This never inspects the original sources, because the answer
 * was never shown the original sources.
 */
export function groundAnswer(answerText: string, approvedText: string): AnswerGrounding {
  let value: unknown;
  try {
    value = JSON.parse(answerText);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return {
      method: GROUNDING_METHOD, status: "unstructured",
      claims: { total: 0, supported: 0, unsupported: 0 }, unsupported: [],
      statement: "The response is not a single structured answer, so no claim could be resolved against the approved context.",
      uncertainty: UNCERTAINTY,
    };
  }
  const parsed = CitedAnswerSchema.safeParse(value);
  if (!parsed.success) {
    return {
      method: GROUNDING_METHOD, status: "unstructured",
      claims: { total: 0, supported: 0, unsupported: 0 }, unsupported: [],
      statement: "The response declares no well-formed citation list, so no claim could be resolved against the approved context.",
      uncertainty: UNCERTAINTY,
    };
  }
  const { citations } = parsed.data;
  if (citations.length === 0) {
    return {
      method: GROUNDING_METHOD, status: "uncited",
      claims: { total: 0, supported: 0, unsupported: 0 }, unsupported: [],
      statement: "The response cites no evidence, so nothing in it is traceable to the approved context.",
      uncertainty: UNCERTAINTY,
    };
  }
  const unsupported = citations.flatMap((citation) => {
    if (occurrenceRange(approvedText, citation.quote, citation.occurrence) !== null) return [];
    const reason = occurrenceRange(approvedText, citation.quote, 1) === null
      ? "absent-from-approved-context" as const
      : "occurrence-not-reached" as const;
    return [{ sourceId: citation.sourceId, quotePreview: preview(citation.quote), occurrence: citation.occurrence, reason }];
  });
  const supported = citations.length - unsupported.length;
  return {
    method: GROUNDING_METHOD,
    status: unsupported.length === 0 ? "grounded" : "ungrounded",
    claims: { total: citations.length, supported, unsupported: unsupported.length },
    unsupported,
    statement: unsupported.length === 0
      ? `All ${citations.length} cited claim(s) resolve to exact text in the approved context.`
      : `${unsupported.length} of ${citations.length} cited claim(s) do not appear in the approved context.`,
    uncertainty: UNCERTAINTY,
  };
}
