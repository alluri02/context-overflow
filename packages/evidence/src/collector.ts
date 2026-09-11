import {
  EVIDENCE_LIMITS,
  EvidenceCategorySchema,
  SourceError,
  createSourceIndex,
  evidenceIdFor,
  hashText,
} from "@context-overflow/core";
import type {
  EvidenceCategory,
  EvidenceSpan,
  ExtractionWarning,
  IngestedSource,
  SourceIndex,
  SourceRange,
} from "@context-overflow/core";

export class EvidenceLimitError extends Error {
  override readonly name = "EvidenceLimitError";
  readonly code: "span-limit" | "content-limit" | "warning-limit";

  constructor(code: EvidenceLimitError["code"], artifactId: string, message: string) {
    super(`Source "${artifactId}": ${message} No partial ledger was produced. Process smaller, explicitly identified sources or batches.`);
    this.code = code;
  }
}

export interface Budget {
  spans: number;
  bytes: number;
  warnings: number;
}

interface Occurrence {
  range: SourceRange;
  category: EvidenceCategory;
  confidence: number;
  reasons: Set<string>;
}

export class Collector {
  readonly source: IngestedSource;
  readonly index: SourceIndex;
  readonly warnings: ExtractionWarning[] = [];
  readonly #occurrences = new Map<string, Occurrence>();
  readonly #warningKeys = new Set<string>();
  readonly #budget: Budget;

  constructor(source: IngestedSource, budget: Budget) {
    this.source = source;
    this.index = createSourceIndex(source.artifact.content);
    this.#budget = budget;
  }

  get count(): number {
    return this.#occurrences.size;
  }

  add(start: number, end: number, category: EvidenceCategory, confidence: number, reason: string): void {
    if (end <= start) {
      throw new SourceError("An extractor attempted to record empty or reversed evidence.");
    }
    const key = `${start}:${end}:${category}`;
    const existing = this.#occurrences.get(key);
    if (existing !== undefined) {
      existing.reasons.add(reason);
      existing.confidence = Math.max(existing.confidence, confidence);
      return;
    }
    const range = this.index.rangeFor(start, end);
    const bytes = range.utf8.end - range.utf8.start;
    if (this.#budget.spans >= EVIDENCE_LIMITS.maxSpans) {
      throw new EvidenceLimitError("span-limit", this.source.artifact.id, `Evidence exceeds the limit of ${EVIDENCE_LIMITS.maxSpans} occurrences.`);
    }
    if (this.#budget.bytes + bytes > EVIDENCE_LIMITS.maxContentBytes) {
      throw new EvidenceLimitError("content-limit", this.source.artifact.id, "Overlapping evidence content exceeds the combined limit of 16 MiB.");
    }
    this.#budget.spans += 1;
    this.#budget.bytes += bytes;
    this.#occurrences.set(key, { range, category, confidence, reasons: new Set([reason]) });
  }

  warn(start: number, end: number, code: ExtractionWarning["code"], message: string): void {
    const key = `${start}:${end}:${code}`;
    if (this.#warningKeys.has(key)) {
      return;
    }
    const range = this.index.rangeFor(start, end);
    if (this.#budget.warnings >= EVIDENCE_LIMITS.maxWarnings) {
      throw new EvidenceLimitError("warning-limit", this.source.artifact.id, `Uncertainty reports exceed the limit of ${EVIDENCE_LIMITS.maxWarnings} warnings.`);
    }
    this.#budget.warnings += 1;
    this.#warningKeys.add(key);
    this.warnings.push({
      code,
      severity: "warning",
      source: { artifactId: this.source.artifact.id, range },
      message,
    });
  }

  finish(): EvidenceSpan[] {
    this.warnings.sort((left, right) => left.source.range.utf16.start - right.source.range.utf16.start
      || left.source.range.utf16.end - right.source.range.utf16.end
      || (left.code < right.code ? -1 : left.code > right.code ? 1 : 0));
    return [...this.#occurrences.values()].sort((left, right) => left.range.utf16.start - right.range.utf16.start
      || left.range.utf16.end - right.range.utf16.end
      || EvidenceCategorySchema.options.indexOf(left.category) - EvidenceCategorySchema.options.indexOf(right.category))
      .map((occurrence) => {
        const content = this.index.content.slice(occurrence.range.utf16.start, occurrence.range.utf16.end);
        return {
          id: evidenceIdFor(this.source.artifact.id, occurrence.range, occurrence.category),
          artifactId: this.source.artifact.id,
          range: occurrence.range,
          content,
          category: occurrence.category,
          confidence: occurrence.confidence,
          protectionReason: [...occurrence.reasons].sort().join(" "),
          hash: hashText(content),
        };
      });
  }
}

export interface Line {
  start: number;
  end: number;
  next: number;
  text: string;
}

export function* sourceLines(content: string): Generator<Line> {
  let start = 0;
  for (let position = 0; position < content.length; position += 1) {
    const unit = content.charCodeAt(position);
    if (unit !== 10 && unit !== 13) {
      continue;
    }
    const end = position;
    if (unit === 13 && content.charCodeAt(position + 1) === 10) {
      position += 1;
    }
    yield { start, end, next: position + 1, text: content.slice(start, end) };
    start = position + 1;
  }
  if (start < content.length) {
    yield { start, end: content.length, next: content.length, text: content.slice(start) };
  }
}

export function capture(match: RegExpMatchArray, group: number): [number, number] {
  const range = match.indices?.[group];
  if (range === undefined) {
    throw new SourceError("A deterministic extractor is missing a required original-source capture.");
  }
  return range;
}

export function structuralStart(text: string): number {
  let start = 0;
  while (start < text.length) {
    const unit = text.charCodeAt(start);
    if (unit === 32 || unit === 9 || unit === 0xfeff) {
      start += 1;
    } else if (unit === 27) {
      const ansi = /^\u001b\[[0-?]*[ -/]*[@-~]/.exec(text.slice(start));
      if (ansi === null) {
        break;
      }
      start += ansi[0].length;
    } else {
      break;
    }
  }
  return start;
}
