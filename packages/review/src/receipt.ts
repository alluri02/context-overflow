import {
  createPipelineFeatureSnapshot,
  createPreparedScoringEnvelope,
  createScoringRepresentation,
  createSourceIndex,
  evaluateEvidenceGate,
  formatSufficiency,
  hashText,
  scoreDeveloperWorkflowEvidence,
  selectScoringProfileV2Detailed,
} from "@context-overflow/core";
import type {
  ArtifactType, ContextWarning, EvidenceCoverage, EvidencePriority, EvidenceSpan,
  EvidenceGate, PreparedSufficiencyV2Result, Readiness, RestorationChoice, SourceMapping, SourceRange,
  TokenChange, TransformationRecord,
} from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";
import type { ReviewStore } from "@context-overflow/retrieval";
import { PageRequestSchema, ReviewError, ReviewRetrievalTargetSchema, TextRequestSchema } from "./contracts.js";
import type { PageRequest, ReviewBinding, ReviewRetrievalTarget, TextRequest, UserDecision } from "./contracts.js";
import { safeDisplay } from "./display.js";
import { assertCurrent, loadReview } from "./workflow.js";
import type { ValidatedReview } from "./workflow.js";

export interface SourceSummary {
  id: string;
  name: string;
  type: ArtifactType;
  hash: string;
  handle: string;
  utf8Bytes: number;
  utf16Units: number;
  evidenceCount: number;
  omissionCount: number;
}

export interface ReceiptSummary {
  kind: "local-context-receipt";
  schemaVersion: 1;
  binding: ReviewBinding;
  status: "pending" | "approved" | "rejected";
  decision: UserDecision | null;
  packageId: string;
  summary: string;
  readiness: Readiness;
  gate: EvidenceGate;
  sufficiencyV2: PreparedSufficiencyV2Result;
  tokenChange: TokenChange;
  original: { utf8Bytes: number; utf16Units: number };
  prepared: { utf8Bytes: number; utf16Units: number };
  counts: { sources: number; evidence: number; visibleEvidence: number; storedEvidence: number; transformations: number; warnings: number; mappings: number; retrieval: number; restorations: number };
  warningCounts: Partial<Record<ContextWarning["code"], number>>;
  sources: SourceSummary[];
}

export function createReceiptSummary(review: ValidatedReview): ReceiptSummary {
  const { document, root } = review.preparation;
  if (review.state.status === "invalidated") {
    throw new ReviewError("stale-review", "Reopen the invalidated review before inspection.");
  }
  const warningCounts: ReceiptSummary["warningCounts"] = {};
  for (const warning of document.context.warnings) {
    warningCounts[warning.code] = (warningCounts[warning.code] ?? 0) + 1;
  }
  const visibleEvidence = document.evidenceCoverage.filter((entry) => entry.outputRange !== null).length;
  const evidenceCounts = new Map<string, number>();
  for (const span of document.context.evidenceManifest) {
    evidenceCounts.set(span.artifactId, (evidenceCounts.get(span.artifactId) ?? 0) + 1);
  }
  const omissionCounts = new Map<string, number>();
  for (const mapping of document.mappings) {
    if (mapping.kind === "omitted") {
      omissionCounts.set(mapping.source.artifactId, (omissionCounts.get(mapping.source.artifactId) ?? 0) + 1);
    }
  }
  const preparedSnapshot = createPipelineFeatureSnapshot({
    request: root.intake.request,
    intent: root.intake.intent.intent,
    intentStatus: root.intake.intent.status,
    sources: root.intake.sources.map(({ artifact }) => artifact),
    target: {
      subject: null,
      repository: null,
      revision: null,
      runId: null,
      pathCaseSensitivity: "sensitive",
      artifactIds: root.intake.sources.map(({ artifact }) => artifact.id),
      authoritativePaths: [],
    },
    profileSelection: selectScoringProfileV2Detailed({
      explicitProfile: null,
      intent: root.intake.intent.intent,
      intentStatus: root.intake.intent.status,
      request: root.intake.request,
      sourceTypes: root.intake.sources.map(({ artifact }) => artifact.type),
    }),
    integrity: review.preparation.integrity,
    readiness: document.context.readiness,
    requestedAction: "read",
  });
  const sufficiencyV2 = scoreDeveloperWorkflowEvidence(createPreparedScoringEnvelope({
    snapshot: preparedSnapshot,
    sources: root.intake.sources.map(({ artifact }) => artifact),
    evidence: document.context.evidenceManifest,
    warnings: document.context.warnings,
    representation: createScoringRepresentation({
      payload: document.context.preparedText,
      evidence: document.context.evidenceManifest,
      visibleEvidenceIds: document.evidenceCoverage
        .filter((coverage) => coverage.outputRange !== null)
        .map((coverage) => coverage.evidenceId),
      tokenChange: document.tokenChange,
      transformations: document.context.transformations,
      mappings: document.mappings,
      restorations: root.schemaVersion === 2 ? root.restorations : [],
      warnings: document.context.warnings,
    }),
  }));
  return {
    kind: "local-context-receipt", schemaVersion: 1, binding: review.binding,
    status: review.state.status, decision: review.state.decision,
    packageId: document.context.id,
    summary: "Local, validated context for inspection. All source bytes remain retrievable. Approval is separate from readiness and from explicit agent handoff.",
    readiness: document.context.readiness, tokenChange: document.tokenChange,
    sufficiencyV2,
    gate: evaluateEvidenceGate({
      integrity: review.preparation.integrity, readiness: document.context.readiness,
      sourceTypes: root.intake.sources.map(({ artifact }) => artifact.type),
      sources: root.intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name, content: artifact.content })),
      evidence: document.context.evidenceManifest,
      estimatedContextTokens: document.tokenChange.after.count, intent: root.intake.intent.intent,
      intentStatus: root.intake.intent.status,
    }),
    original: {
      utf8Bytes: root.intake.sources.reduce((sum, source) => sum + source.artifact.byteLength, 0),
      utf16Units: root.intake.sources.reduce((sum, source) => sum + source.artifact.content.length, 0),
    },
    prepared: { utf8Bytes: Buffer.byteLength(document.context.preparedText), utf16Units: document.context.preparedText.length },
    counts: {
      sources: root.intake.sources.length, evidence: document.context.evidenceManifest.length, visibleEvidence,
      storedEvidence: document.evidenceCoverage.length - visibleEvidence,
      transformations: document.context.transformations.length, warnings: document.context.warnings.length,
      mappings: document.mappings.length, retrieval: document.context.retrievalIndex.length,
      restorations: root.schemaVersion === 2 ? root.restorations.length : 0,
    },
    warningCounts,
    sources: root.intake.sources.map(({ artifact }) => ({
      id: artifact.id, name: artifact.name, type: artifact.type, hash: artifact.hash, handle: `blob:${artifact.hash}`,
      utf8Bytes: artifact.byteLength, utf16Units: artifact.content.length,
      evidenceCount: evidenceCounts.get(artifact.id) ?? 0, omissionCount: omissionCounts.get(artifact.id) ?? 0,
    })),
  };
}

export type EvidenceRow = Omit<EvidenceSpan, "content"> & { contentUtf16Length: number; coverage: EvidenceCoverage; ranking: EvidencePriority };
export interface RetrievalRow { handle: string; hash: string; byteLength: number; sourceOccurrences: number; evidenceOccurrences: number }
export type LedgerRow = EvidenceRow | TransformationRecord | ContextWarning | SourceMapping | RetrievalRow | RestorationChoice;
export interface ReceiptPage {
  binding: ReviewBinding;
  section: PageRequest["section"];
  offset: number;
  total: number;
  nextOffset: number | null;
  items: LedgerRow[];
}

export async function inspectReceipt(store: ReviewStore, expectedAnchor: string): Promise<ReceiptSummary> {
  return createReceiptSummary(await loadReview(store, expectedAnchor));
}

export async function receiptPage(store: ReviewStore, expectedAnchor: string, binding: ReviewBinding, input: PageRequest): Promise<ReceiptPage> {
  const request = PageRequestSchema.parse(input);
  const review = await loadReview(store, expectedAnchor, binding);
  const { document, root } = review.preparation;
  if (request.sourceId !== undefined && !root.intake.sources.some(({ artifact }) => artifact.id === request.sourceId)) {
    throw new ReviewError("invalid-request", "That source does not belong to the selected case.");
  }
  let rows: LedgerRow[];
  if (request.section === "evidence") {
    const ranking = extractEvidence(root.intake).ranking;
    rows = document.context.evidenceManifest
      .map((span, index) => ({ span, index }))
      .filter(({ span }) => request.sourceId === undefined || span.artifactId === request.sourceId)
      .slice(request.offset, request.offset + request.limit)
      .map(({ span, index }) => {
        const coverage = document.evidenceCoverage[index];
        const priority = ranking[index];
        if (coverage === undefined || priority === undefined) {
          throw new ReviewError("invalid-review", "A canonical occurrence is missing its coverage or ranking.");
        }
        const { content, ...metadata } = span;
        return { ...metadata, contentUtf16Length: content.length, coverage, ranking: priority };
      });
    const total = document.context.evidenceManifest.filter((span) => request.sourceId === undefined || span.artifactId === request.sourceId).length;
    await assertCurrent(store, review);
    return paged(review.binding, request, rows, total);
  }
  if (request.section === "transformations") {
    rows = document.context.transformations.filter((record) => request.sourceId === undefined || record.affectedRanges.some((source) => source.artifactId === request.sourceId));
  } else if (request.section === "warnings") {
    rows = document.context.warnings.filter((warning) => request.sourceId === undefined || warning.sources.some((source) => source.artifactId === request.sourceId));
  } else if (request.section === "mappings") {
    rows = document.mappings.filter((mapping) => request.sourceId === undefined || mapping.source.artifactId === request.sourceId);
  } else if (request.section === "restorations") {
    rows = root.schemaVersion === 2 ? root.restorations.filter((choice) => request.sourceId === undefined || choice.source.artifactId === request.sourceId) : [];
  } else {
    rows = document.context.retrievalIndex
      .filter((entry) => request.sourceId === undefined || entry.sources.some((source) => source.artifactId === request.sourceId))
      .map((entry) => ({
        handle: entry.handle, hash: entry.hash, byteLength: entry.byteLength,
        sourceOccurrences: entry.sources.length, evidenceOccurrences: entry.evidenceIds.length,
      }));
  }
  await assertCurrent(store, review);
  return paged(review.binding, request, rows.slice(request.offset, request.offset + request.limit), rows.length);
}

function paged(binding: ReviewBinding, request: PageRequest, items: LedgerRow[], total: number): ReceiptPage {
  if (request.offset > total) {
    throw new ReviewError("invalid-request", "The requested page is beyond this ledger. Return to its first page.");
  }
  return {
    binding, section: request.section, offset: request.offset, total,
    nextOffset: request.offset + items.length < total ? request.offset + items.length : null, items,
  };
}

export interface TextPage {
  binding: ReviewBinding;
  view: TextRequest["view"];
  text: string;
  range: SourceRange;
  totalUtf16: number;
  totalUtf8: number;
  hash: string;
  nextOffset: number | null;
}

export async function reviewText(store: ReviewStore, expectedAnchor: string, binding: ReviewBinding, input: TextRequest): Promise<TextPage> {
  const request = TextRequestSchema.parse(input);
  const review = await loadReview(store, expectedAnchor, binding);
  const { document, root } = review.preparation;
  let text: string;
  if (request.view === "original" || request.view === "prepared") {
    if (request.transformationId !== undefined || request.evidenceId !== undefined) {
      throw new ReviewError("invalid-request", "Source/payload views do not accept an omission or occurrence selector.");
    }
    if (request.sourceId === undefined) {
      if (request.view !== "prepared") {
        throw new ReviewError("invalid-request", "Select an original source by its explicit source ID.");
      }
      text = document.context.preparedText;
    } else {
      const source = root.intake.sources.find(({ artifact }) => artifact.id === request.sourceId);
      if (source === undefined) {
        throw new ReviewError("invalid-request", "That source does not belong to the selected case.");
      }
      text = request.view === "original" ? source.artifact.content
        : document.mappings.filter((mapping) => mapping.source.artifactId === request.sourceId)
          .map((mapping) => document.context.preparedText.slice(mapping.outputRange.utf16.start, mapping.outputRange.utf16.end)).join("");
    }
  } else if (request.view === "omission") {
    if (request.sourceId !== undefined || request.evidenceId !== undefined || request.transformationId === undefined) {
      throw new ReviewError("invalid-request", "An omission view requires only its exact transformation ID.");
    }
    const omission = document.mappings.find((mapping) => mapping.kind === "omitted" && mapping.transformationId === request.transformationId);
    const source = root.intake.sources.find(({ artifact }) => artifact.id === omission?.source.artifactId);
    if (omission?.kind !== "omitted" || source === undefined) {
      throw new ReviewError("invalid-request", "That omission does not belong to this revision.");
    }
    text = source.artifact.content.slice(omission.source.range.utf16.start, omission.source.range.utf16.end);
  } else {
    if (request.sourceId !== undefined || request.transformationId !== undefined || request.evidenceId === undefined) {
      throw new ReviewError("invalid-request", "An evidence view requires only its exact occurrence ID.");
    }
    const span = document.context.evidenceManifest.find((item) => item.id === request.evidenceId);
    if (span === undefined) {
      throw new ReviewError("invalid-request", "That occurrence does not belong to this revision.");
    }
    text = span.content;
  }
  const index = createSourceIndex(text);
  let end = Math.min(text.length, request.offset + request.limit);
  if (end > 0 && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) {
    end -= 1;
  }
  if (request.offset > text.length || (request.offset > 0 && /[\uD800-\uDBFF]/.test(text[request.offset - 1] ?? ""))) {
    throw new ReviewError("invalid-request", "The text offset is outside this view or splits a Unicode scalar. Use the returned nextOffset.");
  }
  await assertCurrent(store, review);
  return {
    binding: review.binding, view: request.view, text: text.slice(request.offset, end),
    range: index.rangeFor(request.offset, end), totalUtf16: text.length, totalUtf8: index.byteLength,
    hash: hashText(text), nextOffset: end < text.length ? end : null,
  };
}

export function formatReceipt(summary: ReceiptSummary): string {
  const count = summary.tokenChange;
  const sufficiency = summary.gate.sufficiency;
  return safeDisplay([
    "Context Overflow - local context receipt",
    summary.summary,
    "",
    sufficiency.statement,
    ...formatSufficiency(sufficiency).split("\n").slice(1),
    summary.sufficiencyV2.status === "scored"
      ? `Shadow v2 prepared score: ${summary.sufficiencyV2.report.composite.percent}% (${summary.sufficiencyV2.report.effectiveVerdict}); v1 remains enforcement authority.`
      : `Shadow v2 prepared score unavailable: ${summary.sufficiencyV2.reason}; v1 remains enforcement authority.`,
    `Gate: ${summary.gate.decision}. ${summary.gate.reasons.join(" ")}`,
    "",
    `Review: ${summary.status}; readiness: ${summary.readiness.status}`,
    `Anchor: ${summary.binding.anchorCaseHandle}`,
    `Case: ${summary.binding.caseHandle}`,
    `Generation: ${summary.binding.generation}; revision: ${summary.binding.revision}`,
    `Package digest: ${summary.binding.packageDigest}`,
    `Payload digest: ${summary.binding.payloadDigest}`,
    `Rendered counts: ${count.before.count} -> ${count.after.count} tokens (${count.delta >= 0 ? "+" : ""}${count.delta}); ${count.after.tokenizer.name} v${count.after.tokenizer.version}; ${count.after.tokenizer.method}; model family ${count.after.tokenizer.modelFamily}.`,
    `Original source bytes: ${summary.original.utf8Bytes}; prepared payload bytes (including framing): ${summary.prepared.utf8Bytes}.`,
    `Evidence: ${summary.counts.evidence} occurrences (${summary.counts.visibleEvidence} visible, ${summary.counts.storedEvidence} stored); transformations: ${summary.counts.transformations}; warnings: ${summary.counts.warnings}; restored blocks: ${summary.counts.restorations}.`,
    ...(summary.readiness.status === "ready" ? [] : summary.readiness.reasons),
    ...summary.sources.map((source) => `Source ${source.id}: ${source.type}, ${source.utf8Bytes} bytes; ${source.hash}; omissions ${source.omissionCount}.`),
    "Inspect ledger pages and original/prepared text before deciding. Approval never invokes an agent.",
    "",
  ].join("\n"));
}

export async function retrieveReviewContent(store: ReviewStore, expectedAnchor: string, binding: ReviewBinding, input: ReviewRetrievalTarget): Promise<Uint8Array> {
  const target = ReviewRetrievalTargetSchema.parse(input);
  const review = await loadReview(store, expectedAnchor, binding);
  const { document, root } = review.preparation;
  let text: string | undefined;
  if (target.kind === "evidence") {
    text = document.context.evidenceManifest.find((span) => span.id === target.evidenceId)?.content;
  } else {
    const mapping = target.kind === "omission"
      ? document.mappings.find((item) => item.kind === "omitted" && item.transformationId === target.transformationId)
      : undefined;
    const reference = target.kind === "handle"
      ? document.context.retrievalIndex.find((item) => item.handle === target.handle)?.sources[0]
      : mapping?.source;
    const source = root.intake.sources.find(({ artifact }) => artifact.id === reference?.artifactId);
    if (reference !== undefined && source !== undefined) {
      text = source.artifact.content.slice(reference.range.utf16.start, reference.range.utf16.end);
    }
  }
  if (text === undefined) {
    throw new ReviewError("invalid-request", "That original, omission or evidence occurrence is not in the selected review.");
  }
  await assertCurrent(store, review);
  return Buffer.from(text, "utf8");
}
