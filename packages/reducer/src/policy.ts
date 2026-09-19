import { PREPARATION_LIMITS, countTokens, hashText } from "@context-overflow/core";
import type {
  ContextWarning, EvidenceSpan, IngestedSource, ReductionOptions, SourceIndex, SourceLine,
  SourceRange, TokenChange, Tokenizer, TransformationRecord,
} from "@context-overflow/core";
import { PreparationLimitError } from "./errors.js";

type Proposal =
  | { operation: "fold-success" | "reduce-boilerplate" | "scope-omission"; range: SourceRange }
  | { operation: "collapse-repetition"; range: SourceRange; representative: SourceRange; occurrenceCount: number };

export interface Omission {
  range: SourceRange;
  content: string;
  marker: string;
  record: TransformationRecord;
}

export function tokenChange(before: string, after: string, tokenizer: Tokenizer): TokenChange {
  const beforeCount = countTokens(before, tokenizer);
  const afterCount = countTokens(after, tokenizer);
  return { before: beforeCount, after: afterCount, delta: afterCount.count - beforeCount.count };
}

export function linePosition(lines: readonly SourceLine[], position: number): number {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const line = lines[middle];
    if (line !== undefined && line.next <= position) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

function markRange(difference: Int32Array, lines: readonly SourceLine[], range: SourceRange, neighbors: number): void {
  const first = Math.max(0, linePosition(lines, range.utf16.start) - neighbors);
  const last = Math.min(lines.length, linePosition(lines, Math.max(range.utf16.start, range.utf16.end - 1)) + 1 + neighbors);
  difference[first] = (difference[first] ?? 0) + 1;
  difference[last] = (difference[last] ?? 0) - 1;
}

function maskFrom(difference: Int32Array, length: number): Uint8Array {
  let sum = 0;
  return Uint8Array.from({ length }, (_, position) => {
    sum += difference[position] ?? 0;
    return sum > 0 ? 1 : 0;
  });
}

const timestampPrefix = /^[ \t]*(?:\[(?:\d{4}-\d{2}-\d{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\]|(?:\d{4}-\d{2}-\d{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})))[ \t]+/;

function reductionText(text: string): string {
  return text.replace(timestampPrefix, "");
}

const contextualEvidenceCategories: ReadonlySet<EvidenceSpan["category"]> = new Set([
  "error-message", "exception-type", "stack-frame", "failing-test", "command", "code", "diff",
]);

function foldOperation(text: string): "fold-success" | "reduce-boilerplate" | undefined {
  const body = reductionText(text);
  if (/^(?:ok \d+(?: - [^\r\n]+)?|PASS(?:[ \t]+[^\r\n]+)?|(?:INFO|DEBUG|TRACE)[: \t]+(?:heartbeat ok|health check passed|operation completed successfully)|Build succeeded\.|found 0 vulnerabilities|Process completed with exit code 0)[ \t]*$/i.test(body)) {
    return "fold-success";
  }
  if (/^##\[(?:group|endgroup|section)\](?:[ \t]+[^\r\n]*)?$/i.test(body)
    || /^(?:Prepare workflow directory|Prepare all required actions|Getting action download info|Complete job name:[ \t]*\S[^\r\n]*|Download action repository[ \t]+\S[^\r\n]*|Syncing repository:[ \t]*\S[^\r\n]*|Checking out the ref|Post job cleanup\.|Cleaning up orphan processes|added \d+ packages, and audited \d+ packages in [\d.]+s)$/i.test(body)
    || /^[ \t]*$|^[ \t]*[-=]{3,}[ \t]*$/.test(body)) {
    return "reduce-boilerplate";
  }
  return undefined;
}

const reasons = {
  "collapse-repetition": "Keep a complete exact repeat and neighboring boundary context; consecutive omitted copies remain unchanged in local storage.",
  "fold-success": "Fold only explicitly successful, unprotected whole lines outside the configured evidence neighbors.",
  "reduce-boilerplate": "Fold only unprotected blank, separator or CI control lines outside the configured evidence neighbors.",
  "scope-omission": "Omit only bytes outside the explicitly selected source ranges; every omitted interval remains exactly retrievable.",
} as const;

function omissionFor(source: IngestedSource, index: SourceIndex, proposal: Proposal, id: string, tokenizer: Tokenizer): Omission {
  const content = index.slice(proposal.range);
  const handle = `blob:${hashText(content)}`;
  const marker = `\n[${id} ${proposal.operation}; ${source.artifact.id} utf8 ${proposal.range.utf8.start}:${proposal.range.utf8.end}; retrieve ${handle}]\n`;
  const sourceReference = { artifactId: source.artifact.id, range: proposal.range };
  const representative = proposal.operation === "collapse-repetition" ? index.slice(proposal.representative) : "";
  const fields = {
    id,
    affectedRanges: proposal.operation === "collapse-repetition"
      ? [{ artifactId: source.artifact.id, range: proposal.representative }, sourceReference]
      : [sourceReference],
    tokenChange: tokenChange(representative + content, representative + marker, tokenizer),
    retrievalHandle: handle,
    reason: reasons[proposal.operation],
  };
  const record: TransformationRecord = proposal.operation === "collapse-repetition"
    ? { ...fields, operation: proposal.operation, occurrenceCount: proposal.occurrenceCount }
    : { ...fields, operation: proposal.operation };
  return { range: proposal.range, content, marker, record };
}

export function chooseOmissions(
  source: IngestedSource,
  index: SourceIndex,
  lines: readonly SourceLine[],
  evidence: readonly EvidenceSpan[],
  warnings: readonly ContextWarning[],
  options: ReductionOptions,
  tokenizer: Tokenizer,
  transformationOffset: number,
): Omission[] {
  if (source.classification.status === "unknown" || evidence.length === 0
    || source.classification.candidates.some((candidate) => candidate.type === "source" || candidate.type === "diff")) {
    return [];
  }
  const foldDifference = new Int32Array(lines.length + 1);
  const fixedDifference = new Int32Array(lines.length + 1);
  for (const span of evidence) {
    // Timestamps, paths, coordinates and identifiers are independently
    // retrievable evidence, but treating every metadata capture as a causal
    // anchor makes timestamp-prefixed CI logs protect their entire source.
    if (contextualEvidenceCategories.has(span.category)) {
      markRange(foldDifference, lines, span.range, options.neighborLines);
    }
    if (span.category === "code" || span.category === "diff") {
      markRange(fixedDifference, lines, span.range, options.neighborLines);
    }
  }
  for (const warning of warnings) {
    if (warning.code === "ambiguous-input" && warning.message.startsWith("[unclassified-source]")) continue;
    for (const reference of warning.sources) {
      if (reference.artifactId === source.artifact.id) {
        markRange(foldDifference, lines, reference.range, options.neighborLines);
        markRange(fixedDifference, lines, reference.range, options.neighborLines);
      }
    }
  }
  const foldMask = maskFrom(foldDifference, lines.length);
  const fixedMask = maskFrom(fixedDifference, lines.length);
  const omittedMask = new Uint8Array(lines.length);
  const rawLines = lines.map((line) => index.content.slice(line.start, line.next));
  const proposals: Proposal[] = [];
  const rangeForLines = (start: number, end: number): SourceRange => {
    const first = lines[start];
    const last = lines[end - 1];
    if (first === undefined || last === undefined) {
      throw new Error("A reduction candidate has no complete original lines.");
    }
    return index.rangeFor(first.start, last.next);
  };
  const worthwhile = (proposal: Proposal): boolean =>
    omissionFor(source, index, proposal, `transform-${PREPARATION_LIMITS.maxTransformations}`, tokenizer).record.tokenChange.delta < 0;

  let position = 0;
  while (position < lines.length) {
    let runEnd = position + 1;
    for (let period = 1; period <= PREPARATION_LIMITS.maxRepeatLines && position + 2 * period <= lines.length; period += 1) {
      if (rawLines[position] !== rawLines[position + period]) {
        continue;
      }
      let cursor = position + period;
      while (cursor < lines.length && rawLines[cursor] === rawLines[position + (cursor - position) % period]) {
        cursor += 1;
      }
      const copies = Math.floor((cursor - position) / period);
      if (copies < 2) {
        continue;
      }
      runEnd = position + copies * period;
      // Whole boundary copies retain at least N physical lines on either side,
      // even when neighboring unique evidence is just outside the repeat run.
      const boundary = Math.ceil(options.neighborLines / period);
      const firstOmitted = position + (1 + boundary) * period;
      const afterOmitted = runEnd - boundary * period;
      if (afterOmitted > firstOmitted && !fixedMask.subarray(firstOmitted, afterOmitted).includes(1)) {
        const proposal: Proposal = {
          operation: "collapse-repetition",
          range: rangeForLines(firstOmitted, afterOmitted),
          representative: rangeForLines(position, position + period),
          occurrenceCount: (afterOmitted - firstOmitted) / period + 1,
        };
        if (worthwhile(proposal)) {
          proposals.push(proposal);
          omittedMask.fill(1, firstOmitted, afterOmitted);
          foldMask.fill(1, position, firstOmitted);
          foldMask.fill(1, afterOmitted, runEnd);
        }
      }
      break;
    }
    position = runEnd;
  }

  position = 0;
  while (position < lines.length) {
    const line = lines[position];
    const operation = line === undefined || foldMask[position] === 1 || omittedMask[position] === 1 ? undefined : foldOperation(line.text);
    if (operation === undefined) {
      position += 1;
      continue;
    }
    let end = position + 1;
    while (end < lines.length && foldMask[end] !== 1 && omittedMask[end] !== 1 && foldOperation(lines[end]?.text ?? "") === operation) {
      end += 1;
    }
    const proposal = { operation, range: rangeForLines(position, end) };
    if (worthwhile(proposal)) {
      proposals.push(proposal);
    }
    position = end;
  }
  proposals.sort((left, right) => left.range.utf16.start - right.range.utf16.start);
  const omissions: Omission[] = [];
  for (const proposal of proposals) {
    const omission = omissionFor(source, index, proposal, `transform-${transformationOffset + omissions.length + 1}`, tokenizer);
    // Tokenizers need not be monotone in identifier length. The preliminary
    // marker is only a candidate filter; acceptance uses the actual final ID.
    if (omission.record.tokenChange.delta >= 0) {
      continue;
    }
    if (omissions.length + transformationOffset >= PREPARATION_LIMITS.maxTransformations) {
      throw new PreparationLimitError("transformation-limit", `The complete transformation ledger exceeds ${PREPARATION_LIMITS.maxTransformations} records.`);
    }
    omissions.push(omission);
  }
  return omissions;
}

export function applyRetentions(
  source: IngestedSource,
  index: SourceIndex,
  originalOmissions: readonly Omission[],
  retainedRanges: readonly SourceRange[],
  tokenizer: Tokenizer,
  transformationOffset: number,
): Omission[] {
  const omissions: Omission[] = [];
  for (const original of originalOmissions) {
    if (retainedRanges.some((range) => range.utf16.start < original.range.utf16.end && range.utf16.end > original.range.utf16.start)) {
      continue;
    }
    const record = original.record;
    let proposal: Proposal;
    if (record.operation === "collapse-repetition") {
      const representative = record.affectedRanges[0]?.range;
      if (representative === undefined) {
        throw new Error("A canonical repetition has no retained representative.");
      }
      proposal = { operation: record.operation, range: original.range, representative, occurrenceCount: record.occurrenceCount };
    } else if (record.operation === "fold-success" || record.operation === "reduce-boilerplate" || record.operation === "scope-omission") {
      proposal = { operation: record.operation, range: original.range };
    } else {
      throw new Error("Only canonical omission operations can be retained or renumbered.");
    }
    const omission = omissionFor(source, index, proposal, `transform-${transformationOffset + omissions.length + 1}`, tokenizer);
    if (omission.record.tokenChange.delta < 0) {
      omissions.push(omission);
    }
  }
  return omissions;
}

export function chooseScopedOmissions(
  source: IngestedSource,
  index: SourceIndex,
  selectedRanges: readonly SourceRange[],
  tokenizer: Tokenizer,
  transformationOffset: number,
): Omission[] {
  const boundaries = [0, ...selectedRanges.flatMap((range) => [range.utf16.start, range.utf16.end]), source.artifact.content.length]
    .sort((left, right) => left - right);
  const omissions: Omission[] = [];
  for (let position = 0; position + 1 < boundaries.length; position += 1) {
    const start = boundaries[position];
    const end = boundaries[position + 1];
    if (start === undefined || end === undefined || start >= end || selectedRanges.some((range) => range.utf16.start <= start && end <= range.utf16.end)) {
      continue;
    }
    const proposal: Proposal = { operation: "scope-omission", range: index.rangeFor(start, end) };
    const omission = omissionFor(source, index, proposal, `transform-${transformationOffset + omissions.length + 1}`, tokenizer);
    if (omission.record.tokenChange.delta < 0) {
      omissions.push(omission);
    }
  }
  return omissions;
}
