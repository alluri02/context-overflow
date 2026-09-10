import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  EvidenceCategorySchema,
  EvidenceIdSchema,
  EvidenceSpanSchema,
  SourceReferenceSchema,
} from "./contracts.js";
import type { EvidenceSpan } from "./contracts.js";
import { INTAKE_LIMITS, IntakeOutputSchema } from "./intake.js";
import type { IntakeOutput } from "./intake.js";
import { DescriptionSchema, SourceError, createSourceIndex } from "./source.js";

export const EVIDENCE_LIMITS = Object.freeze({
  maxSpans: 65_536,
  maxContentBytes: 16 * 1024 * 1024,
  maxWarnings: 4_096,
  maxReasonLength: 1_024,
});

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

function checkIntakeBounds(input: unknown, context: z.RefinementCtx, path: (string | number)[]): void {
  if (!isRecord(input) || !Array.isArray(input.sources)) {
    return;
  }
  if (typeof input.request === "string" && (input.request.length > INTAKE_LIMITS.maxRequestBytes
    || Buffer.byteLength(input.request, "utf8") > INTAKE_LIMITS.maxRequestBytes)) {
    context.addIssue({ code: "custom", path: [...path, "request"], message: "The task request exceeds the limit of 16 KiB of UTF-8." });
    return;
  }
  if (input.sources.length > INTAKE_LIMITS.maxSources) {
    context.addIssue({ code: "custom", path: [...path, "sources"], message: "Extraction accepts at most 32 sources." });
    return;
  }
  let total = 0;
  const sources: unknown[] = input.sources;
  for (const [position, source] of sources.entries()) {
    if (!isRecord(source) || !isRecord(source.artifact) || typeof source.artifact.content !== "string") {
      continue;
    }
    const content = source.artifact.content;
    if (content.length > INTAKE_LIMITS.maxSourceBytes || Buffer.byteLength(content, "utf8") > INTAKE_LIMITS.maxSourceBytes) {
      context.addIssue({
        code: "custom",
        path: [...path, "sources", position, "artifact", "content"],
        message: "Extraction requires sources of at most 1 MiB of UTF-8; no source is truncated.",
      });
      return;
    }
    total += Buffer.byteLength(content, "utf8");
    if (total > INTAKE_LIMITS.maxTotalBytes) {
      context.addIssue({ code: "custom", path: [...path, "sources"], message: "Extraction sources exceed the combined limit of 4 MiB." });
      return;
    }
  }
}

// Check work bounds before nested schemas hash source/evidence content.
export const ExtractionInputSchema = z.unknown().superRefine((input, context) => {
  checkIntakeBounds(input, context, []);
}).pipe(IntakeOutputSchema);

export const EvidencePrioritySchema = z.strictObject({
  evidenceId: EvidenceIdSchema,
  priority: z.number().int().min(0).max(100),
  reason: DescriptionSchema.max(EVIDENCE_LIMITS.maxReasonLength),
});

export type EvidencePriority = z.infer<typeof EvidencePrioritySchema>;

export const ExtractionWarningSchema = z.strictObject({
  code: z.enum([
    "unclassified-source",
    "no-recognized-evidence",
    "truncated-stack-trace",
    "unterminated-code-fence",
    "incomplete-diff",
  ]),
  severity: z.literal("warning"),
  source: SourceReferenceSchema,
  message: DescriptionSchema.max(EVIDENCE_LIMITS.maxReasonLength),
});

export type ExtractionWarning = z.infer<typeof ExtractionWarningSchema>;

const ledgerShape = z.strictObject({
  schemaVersion: z.literal(1),
  method: z.literal("deterministic-v1"),
  intake: IntakeOutputSchema,
  evidence: z.array(EvidenceSpanSchema).max(EVIDENCE_LIMITS.maxSpans),
  ranking: z.array(EvidencePrioritySchema).max(EVIDENCE_LIMITS.maxSpans),
  warnings: z.array(ExtractionWarningSchema).max(EVIDENCE_LIMITS.maxWarnings),
});

function comparePositions(left: EvidenceSpan, right: EvidenceSpan): number {
  return left.range.utf16.start - right.range.utf16.start
    || left.range.utf16.end - right.range.utf16.end
    || EvidenceCategorySchema.options.indexOf(left.category) - EvidenceCategorySchema.options.indexOf(right.category);
}

export const EvidenceLedgerSchema = z.unknown().superRefine((input, context) => {
  if (!isRecord(input)) {
    return;
  }
  checkIntakeBounds(input.intake, context, ["intake"]);
  for (const [field, limit] of [
    ["evidence", EVIDENCE_LIMITS.maxSpans],
    ["ranking", EVIDENCE_LIMITS.maxSpans],
    ["warnings", EVIDENCE_LIMITS.maxWarnings],
  ] as const) {
    const entries: unknown = input[field];
    if (Array.isArray(entries) && entries.length > limit) {
      context.addIssue({ code: "custom", path: [field], message: `Ledger ${field} exceeds its limit of ${limit}; partial ledgers are not accepted.` });
      return;
    }
  }
  if (!Array.isArray(input.evidence)) {
    return;
  }
  let bytes = 0;
  const spans: unknown[] = input.evidence;
  for (const [position, span] of spans.entries()) {
    if (!isRecord(span)) {
      continue;
    }
    if (typeof span.protectionReason === "string" && span.protectionReason.length > EVIDENCE_LIMITS.maxReasonLength) {
      context.addIssue({ code: "custom", path: ["evidence", position, "protectionReason"], message: "Protection reason exceeds the ledger metadata limit." });
      return;
    }
    if (typeof span.content === "string") {
      if (span.content.length > EVIDENCE_LIMITS.maxContentBytes - bytes) {
        context.addIssue({ code: "custom", path: ["evidence"], message: "Ledger evidence content exceeds the combined limit of 16 MiB." });
        return;
      }
      bytes += Buffer.byteLength(span.content, "utf8");
      if (bytes > EVIDENCE_LIMITS.maxContentBytes) {
        context.addIssue({ code: "custom", path: ["evidence"], message: "Ledger evidence content exceeds the combined limit of 16 MiB." });
        return;
      }
    }
  }
}).pipe(ledgerShape.superRefine((ledger, context) => {
  const sources = new Map(ledger.intake.sources.map(({ artifact }, order) => [
    artifact.id, { index: createSourceIndex(artifact.content), order },
  ]));
  const ids = new Set<string>();
  const populated = new Set<string>();
  let previous: EvidenceSpan | undefined;
  let previousOrder = -1;
  if (ledger.ranking.length !== ledger.evidence.length) {
    context.addIssue({ code: "custom", path: ["ranking"], message: "Ranking must reference every protected occurrence exactly once." });
    return;
  }
  for (const [position, span] of ledger.evidence.entries()) {
    const source = sources.get(span.artifactId);
    if (source === undefined) {
      context.addIssue({ code: "custom", path: ["evidence", position, "artifactId"], message: "Evidence references a missing original source." });
      return;
    }
    if (ids.has(span.id)) {
      context.addIssue({ code: "custom", path: ["evidence", position, "id"], message: "Duplicate occurrence identity; combine rule reasons, not distinct occurrences." });
      return;
    }
    if (source.order < previousOrder || (previous && source.order === previousOrder && comparePositions(previous, span) > 0)) {
      context.addIssue({ code: "custom", path: ["evidence", position], message: "Evidence must remain in source order, then UTF-16 start/end and category enum order." });
      return;
    }
    try {
      if (source.index.slice(span.range) !== span.content) {
        context.addIssue({ code: "custom", path: ["evidence", position, "content"], message: "Evidence content does not match its range in the original source." });
        return;
      }
    } catch (error) {
      if (!(error instanceof SourceError)) {
        throw error;
      }
      context.addIssue({ code: "custom", path: ["evidence", position, "range"], message: error.message });
      return;
    }
    if (ledger.ranking[position]?.evidenceId !== span.id) {
      context.addIssue({ code: "custom", path: ["ranking", position, "evidenceId"], message: "Ranking entries must reference the corresponding evidence ID in source order." });
      return;
    }
    ids.add(span.id);
    populated.add(span.artifactId);
    previous = span;
    previousOrder = source.order;
  }
  const warningIds = new Set<string>();
  const unclassified = new Set<string>();
  const empty = new Set<string>();
  for (const [position, warning] of ledger.warnings.entries()) {
    const { artifactId, range } = warning.source;
    const source = sources.get(artifactId);
    if (source === undefined) {
      context.addIssue({ code: "custom", path: ["warnings", position, "source"], message: "Warning references a missing original source." });
      return;
    }
    try {
      source.index.slice(range);
    } catch (error) {
      if (!(error instanceof SourceError)) {
        throw error;
      }
      context.addIssue({ code: "custom", path: ["warnings", position, "source", "range"], message: error.message });
      return;
    }
    const key = `${artifactId}:${range.utf16.start}:${range.utf16.end}:${warning.code}`;
    if (warningIds.has(key)) {
      context.addIssue({ code: "custom", path: ["warnings", position], message: "Duplicate extraction warning reference." });
      return;
    }
    warningIds.add(key);
    if (warning.code === "unclassified-source" || warning.code === "no-recognized-evidence") {
      if (range.utf16.start !== 0 || range.utf16.end !== source.index.content.length) {
        context.addIssue({ code: "custom", path: ["warnings", position, "source"], message: "Source-level uncertainty must reference the complete original source." });
        return;
      }
      (warning.code === "unclassified-source" ? unclassified : empty).add(artifactId);
    }
  }
  for (const [position, { artifact, classification }] of ledger.intake.sources.entries()) {
    if ((classification.status !== "recognized") !== unclassified.has(artifact.id)) {
      context.addIssue({ code: "custom", path: ["intake", "sources", position], message: "Mixed/unknown sources require an explicit unclassified-source warning, and recognized sources must not have one." });
      return;
    }
    if ((!populated.has(artifact.id)) !== empty.has(artifact.id)) {
      context.addIssue({ code: "custom", path: ["intake", "sources", position], message: "Sources with no recognized evidence require an explicit no-recognized-evidence warning, not implied readiness." });
      return;
    }
  }
}, { when: (payload) => payload.issues.length === 0 }));

export type EvidenceLedger = z.infer<typeof EvidenceLedgerSchema>;

export function validateEvidenceLedger(original: IntakeOutput, input: unknown): EvidenceLedger {
  const intake = ExtractionInputSchema.parse(original);
  const ledger = EvidenceLedgerSchema.parse(input);
  if (ledger.intake.sources.length !== intake.sources.length) {
    throw new SourceError("Ledger source count does not match the independently supplied intake.");
  }
  for (const [position, { artifact }] of intake.sources.entries()) {
    const recorded = ledger.intake.sources[position]?.artifact;
    if (recorded === undefined || !isDeepStrictEqual(recorded, artifact)) {
      throw new SourceError(`Ledger source at position ${position} does not match the independently supplied original source.`);
    }
  }
  return ledger;
}
