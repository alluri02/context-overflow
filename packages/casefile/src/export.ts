import { hashText } from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";
import type { ReviewStore } from "@context-overflow/retrieval";
import { createReceiptSummary, loadReview } from "@context-overflow/review";
import { CASEFILE_LIMITS, CaseFileError, digestEvidence, sealCaseFile } from "./contracts.js";
import type { CaseFile, EvidenceDigestInput } from "./contracts.js";
import { replayPrompt, withReplayPrompt } from "./replay.js";
import type { ReplayInput } from "./replay.js";

export const PRODUCER_VERSION = "0.1.0";

function sealEvidence(input: Omit<ReplayInput, "evidenceDigest">): ReplayInput {
  return { ...input, evidenceDigest: digestEvidence(input as EvidenceDigestInput) };
}

export interface ExportOptions {
  readonly producedAt?: string;
  readonly includeEvidenceContent?: boolean;
}

export async function exportCaseFile(store: ReviewStore, expectedAnchor: string, options: ExportOptions = {}): Promise<CaseFile> {
  const review = await loadReview(store, expectedAnchor);
  const summary = createReceiptSummary(review);
  const { document, root } = review.preparation;
  const ranking = extractEvidence(root.intake).ranking;
  if (document.context.evidenceManifest.length > CASEFILE_LIMITS.maxEvidence) {
    throw new CaseFileError("size-limit", `A case file carries at most ${CASEFILE_LIMITS.maxEvidence} evidence occurrences. Restore fewer blocks or split the case.`);
  }
  const omissions = document.mappings.filter((mapping) => mapping.kind === "omitted");
  if (omissions.length > CASEFILE_LIMITS.maxOmissions) {
    throw new CaseFileError("size-limit", `A case file carries at most ${CASEFILE_LIMITS.maxOmissions} omission records.`);
  }
  const body = withReplayPrompt(sealEvidence({
    kind: "context-overflow-case-file",
    schemaVersion: 1,
    method: "case-file-v1",
    producer: { name: "context-overflow", version: PRODUCER_VERSION },
    producedAt: options.producedAt ?? new Date().toISOString(),
    task: {
      request: root.intake.request,
      intent: root.intake.intent.intent,
      intentStatus: root.intake.intent.status,
    },
    binding: summary.binding,
    readiness: summary.readiness,
    sufficiency: summary.gate.sufficiency,
    sufficiencyV2: summary.sufficiencyV2,
    gate: summary.gate,
    tokenChange: summary.tokenChange,
    sources: summary.sources.map((source) => ({
      id: source.id, name: source.name, type: source.type, hash: source.hash, handle: source.handle,
      utf8Bytes: source.utf8Bytes, evidenceCount: source.evidenceCount, omissionCount: source.omissionCount,
      supplied: true,
    })),
    evidence: document.context.evidenceManifest.map((span, index) => {
      const coverage = document.evidenceCoverage[index];
      const priority = ranking[index];
      if (coverage === undefined || priority === undefined) {
        throw new CaseFileError("evidence-mismatch", "A canonical occurrence is missing its coverage or ranking; no partial case file is produced.");
      }
      return {
        id: span.id, sourceId: span.artifactId, category: span.category, range: span.range,
        hash: span.hash, content: span.content, priority: priority.priority,
        visible: coverage.outputRange !== null,
      };
    }),
    omissions: omissions.map((mapping) => {
      if (mapping.kind !== "omitted") {
        throw new CaseFileError("invalid-case-file", "An omission mapping changed kind during export.");
      }
      const entry = document.context.retrievalIndex.find((item) => item.handle === mapping.retrievalHandle);
      const record = document.context.transformations.find((item) => item.id === mapping.transformationId);
      if (entry === undefined || record === undefined) {
        throw new CaseFileError("evidence-mismatch", "An omission has no retrievable blob or transformation record.");
      }
      return {
        transformationId: mapping.transformationId, operation: record.operation, sourceId: mapping.source.artifactId,
        range: mapping.source.range, retrievalHandle: mapping.retrievalHandle, utf8Bytes: entry.byteLength,
      };
    }),
    warnings: document.context.warnings,
    preparedTextHash: hashText(document.context.preparedText),
    preparedTextUtf8Bytes: Buffer.byteLength(document.context.preparedText, "utf8"),
  }));
  const file = sealCaseFile(body);
  const encoded = Buffer.byteLength(JSON.stringify(file), "utf8");
  if (encoded > CASEFILE_LIMITS.maxBytes) {
    throw new CaseFileError("size-limit", "The case file exceeds 16 MiB. Restore fewer blocks before exporting.");
  }
  return file;
}

export function caseFileReplayPrompt(file: CaseFile): string {
  const { bodyDigest: _bodyDigest, replayPromptHash: _replayPromptHash, ...rest } = file;
  return replayPrompt(rest);
}
