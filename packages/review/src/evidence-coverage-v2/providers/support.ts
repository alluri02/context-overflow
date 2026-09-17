import type {
  EvidenceCoverageV2FailureCoverageRecord,
  OriginalDiagnosticFailure,
} from "@context-overflow/core";
import type { MaterialFailure } from "../failure-set.js";
import type { PipelineEvidenceCoverageAdapterContext } from "../pipeline-adapter.js";

export function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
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

export function sourceContent(
  context: PipelineEvidenceCoverageAdapterContext,
  sourceId: string,
): string {
  return context.input.intake.sources
    .find(({ artifact }) => artifact.id === sourceId)?.artifact.content ?? "";
}
