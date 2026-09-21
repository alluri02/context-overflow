import { gateFor, hashText } from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";
import type { ReviewStore } from "@context-overflow/retrieval";
import { createReceiptSummary, loadReview, projectPipelineCaseFile } from "@context-overflow/review";
import type { ValidatedReview } from "@context-overflow/review";
import { CASEFILE_LIMITS, CaseFileError, digestEvidence, omissionPortability, sealCaseFile } from "./contracts.js";
import type { CaseFile, EvidenceDigestInput } from "./contracts.js";
import { replayPrompt, withReplayPrompt } from "./replay.js";
import type { ReplayInput } from "./replay.js";

export const PRODUCER_VERSION = "0.1.0";

function sealEvidence<T extends Omit<ReplayInput, "evidenceDigest">>(input: T): T & { evidenceDigest: string } {
  return { ...input, evidenceDigest: digestEvidence(input as unknown as EvidenceDigestInput) };
}

function omissionContent(
  review: ValidatedReview,
  sourceId: string,
  range: { readonly utf16: { readonly start: number; readonly end: number } },
  retrievalHandle: string,
): string {
  const source = review.preparation.root.intake.sources.find(({ artifact }) => artifact.id === sourceId);
  if (source === undefined) {
    throw new CaseFileError("evidence-mismatch", "An omission references a source that is not present in the independently validated intake.");
  }
  const content = source.artifact.content.slice(range.utf16.start, range.utf16.end);
  if (`blob:${hashText(content)}` !== retrievalHandle) {
    throw new CaseFileError("evidence-mismatch", "An omission's embedded content does not match its independently validated retrieval handle.");
  }
  return content;
}

export interface ExportOptions {
  readonly producedAt?: string;
  readonly includeEvidenceContent?: boolean;
  readonly includeOmissionContent?: boolean;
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
  const includeOmissionContent = options.includeOmissionContent ?? options.includeEvidenceContent ?? false;
  const omissionRecords = omissions.map((mapping) => {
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
      content: includeOmissionContent
        ? omissionContent(review, mapping.source.artifactId, mapping.source.range, mapping.retrievalHandle)
        : null,
    };
  });
  const common = {
    kind: "context-overflow-case-file" as const,
    producer: { name: "context-overflow" as const, version: PRODUCER_VERSION },
    producedAt: options.producedAt ?? new Date().toISOString(),
    task: {
      request: root.intake.request,
      intent: root.intake.intent.intent,
      intentStatus: root.intake.intent.status,
    },
    binding: summary.binding,
    readiness: summary.readiness,
    tokenChange: summary.tokenChange,
    sources: summary.sources.map((source) => ({
      id: source.id, name: source.name, type: source.type, hash: source.hash, handle: source.handle,
      utf8Bytes: source.utf8Bytes, evidenceCount: source.evidenceCount, omissionCount: source.omissionCount,
      supplied: true as const,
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
    warnings: document.context.warnings,
    preparedTextHash: hashText(document.context.preparedText),
    preparedTextUtf8Bytes: Buffer.byteLength(document.context.preparedText, "utf8"),
  };
  const body = review.pipeline === undefined && summary.schemaVersion === 1
    ? withReplayPrompt(sealEvidence({
        ...common,
        schemaVersion: 1 as const,
        method: "case-file-v1" as const,
        sufficiency: summary.gate.sufficiency,
        gate: summary.gate,
        omissions: omissionRecords.map(({ content: _content, ...omission }) => omission),
      }))
    : review.pipeline !== undefined && review.evidenceCoverage !== undefined
      && summary.schemaVersion === 2
      ? (() => {
          const legacyGate = gateFor(review.pipeline.body.legacyScore, {
            integrity: review.preparation.integrity,
            readiness: document.context.readiness,
            sourceTypes: root.intake.sources.map(({ artifact }) => artifact.type),
            evidence: document.context.evidenceManifest,
            estimatedContextTokens: document.tokenChange.after.count,
            intent: root.intake.intent.intent,
          });
          return withReplayPrompt(sealEvidence({
            ...common,
            schemaVersion: 2 as const,
            method: "case-file-v2" as const,
            sufficiency: legacyGate.sufficiency,
            gate: legacyGate,
            omissions: omissionRecords,
            portable: {
              omissions: omissionPortability({ schemaVersion: 2, omissions: omissionRecords }),
            },
            evidenceCoverageV2: review.evidenceCoverage.body.result,
            pipeline: projectPipelineCaseFile(
              review.pipeline,
              "pipeline" in review.binding ? review.binding.pipeline.assessment.handle : review.pipeline.digest,
              review.evidenceCoverage,
            ),
          }));
        })()
      : (() => {
          throw new CaseFileError(
            "invalid-case-file",
            "Pipeline case-file export requires a current Evidence Coverage sidecar.",
          );
        })();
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
