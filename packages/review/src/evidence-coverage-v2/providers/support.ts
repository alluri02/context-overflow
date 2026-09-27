import type {
  EvidenceCoverageV2FailureCoverageRecord,
  OriginalDiagnosticFailure,
} from "@context-overflow/core";
import type { MaterialFailure } from "../failure-set.js";
import type { PipelineEvidenceCoverageAdapterContext } from "../pipeline-adapter.js";

export function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function elidedStackFrameIds(context: PipelineEvidenceCoverageAdapterContext): ReadonlySet<string> {
  return new Set(context.input.optimization.noise.preparedContext.context.evidenceManifest
    .filter((span) => span.category === "stack-frame"
      && /^\s*(?:(?:\.{3}|\u2026)\s*\d+\s+(?:more|lines?)\b|\[(?:stack\s+)?truncated\]|(?:stack|trace)\s+(?:truncated|elided)\b)/i.test(span.content))
    .map((span) => span.id));
}

export function record(
  material: MaterialFailure,
  status: EvidenceCoverageV2FailureCoverageRecord["status"],
  evidenceIds: readonly string[],
  reasonCodes: readonly string[],
): EvidenceCoverageV2FailureCoverageRecord {
  return {
    failureId: material.failure.failureId,
    sourceId: material.failure.sourceId,
    status,
    evidenceIds: unique(evidenceIds).slice(0, 64),
    reasonCodes: unique(reasonCodes).slice(0, 16),
  };
}

export function accessibleEvidence(
  context: PipelineEvidenceCoverageAdapterContext,
  failure: OriginalDiagnosticFailure,
  categories?: readonly string[],
): string[] {
  return failure.evidenceIds.filter((id) => {
    const access = context.evidenceAccess.byEvidenceId.get(id);
    return access !== undefined
      && (access.status === "visible" || access.status === "verified-retrievable")
      && (categories === undefined || categories.includes(access.occurrence.category));
  });
}

export function provenanceForRecords(
  context: PipelineEvidenceCoverageAdapterContext,
  records: readonly EvidenceCoverageV2FailureCoverageRecord[],
): string[] {
  return context.provenanceIdsForEvidence(records.flatMap(({ evidenceIds }) => evidenceIds));
}
