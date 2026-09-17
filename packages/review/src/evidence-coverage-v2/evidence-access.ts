import {
  EVIDENCE_COVERAGE_V2_LIMITS,
  hashText,
  type EvidenceCoverageV2BindingOccurrence,
  type EvidenceCoverageV2EvidenceSetBinding,
  type EvidenceCoverageV2Provenance,
  type OptimizationResult,
} from "@context-overflow/core";
import type { EvidenceRetrievalCapability } from "./ports.js";

export type EvidenceAccessStatus =
  | "visible"
  | "verified-retrievable"
  | "stored-only"
  | "unavailable";

export interface EvidenceAccessRecord {
  readonly occurrence: EvidenceCoverageV2BindingOccurrence;
  readonly status: EvidenceAccessStatus;
}

export interface EvidenceAccess {
  readonly records: readonly EvidenceAccessRecord[];
  readonly byEvidenceId: ReadonlyMap<string, EvidenceAccessRecord>;
  readonly binding: EvidenceCoverageV2EvidenceSetBinding;
  accessibleEvidenceIds(categories?: readonly string[]): string[];
  provenanceFor(
    preferredEvidenceIds: readonly string[],
    maxItems?: number,
  ): {
    readonly provenance: EvidenceCoverageV2Provenance[];
    readonly provenanceIdByEvidenceId: ReadonlyMap<string, string>;
  };
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export async function createEvidenceAccess(input: {
  readonly optimization: OptimizationResult;
  readonly caseHandle: string;
  readonly retrievalCapability?: EvidenceRetrievalCapability;
  readonly signal: AbortSignal;
}): Promise<EvidenceAccess> {
  const manifest = input.optimization.noise.preparedContext.context.evidenceManifest;
  const coverage = input.optimization.noise.preparedContext.evidenceCoverage;
  const records = await Promise.all(manifest.map(async (span, index): Promise<EvidenceAccessRecord> => {
    const entry = coverage[index];
    const occurrence: EvidenceCoverageV2BindingOccurrence = {
      evidenceId: span.id,
      sourceId: span.artifactId,
      range: span.range,
      category: span.category,
      hash: span.hash,
      visible: entry?.outputRange !== null && entry !== undefined,
      retrievalHandle: entry?.storage.handle ?? input.caseHandle,
    };
    if (entry === undefined || entry.evidenceId !== span.id) {
      return { occurrence, status: "unavailable" };
    }
    if (entry.outputRange !== null) {
      return { occurrence, status: "visible" };
    }
    const retrievable = input.retrievalCapability === undefined ? false
      : await input.retrievalCapability.canRetrieve({
        caseHandle: input.caseHandle,
        evidenceId: span.id,
        retrievalHandle: entry.storage.handle,
      }, input.signal);
    return {
      occurrence,
      status: retrievable ? "verified-retrievable" : "stored-only",
    };
  }));
  const byEvidenceId = new Map(records.map((record) => [
    record.occurrence.evidenceId,
    record,
  ]));
  const digest = hashText(JSON.stringify(records.map(({ occurrence, status }) => ({
    evidenceId: occurrence.evidenceId,
    sourceId: occurrence.sourceId,
    range: occurrence.range,
    category: occurrence.category,
    hash: occurrence.hash,
    status,
  }))));
  const accessible = records.filter(({ status }) =>
    status === "visible" || status === "verified-retrievable");

  return {
    records,
    byEvidenceId,
    binding: {
      totalOccurrenceCount: records.length,
      evaluatedOccurrenceCount: records.length,
      digest,
      exemplarEvidenceIds: accessible
        .slice(0, EVIDENCE_COVERAGE_V2_LIMITS.maxCitedOccurrences)
        .map(({ occurrence }) => occurrence.evidenceId),
      truncated: false,
    },
    accessibleEvidenceIds(categories) {
      return records.flatMap(({ occurrence, status }) =>
        (status === "visible" || status === "verified-retrievable")
          && (categories === undefined || categories.includes(occurrence.category))
          ? [occurrence.evidenceId] : []);
    },
    provenanceFor(preferredEvidenceIds, maxItems) {
      const orderedIds = unique([
        ...preferredEvidenceIds,
        ...accessible.map(({ occurrence }) => occurrence.evidenceId),
      ]).slice(0, maxItems ?? EVIDENCE_COVERAGE_V2_LIMITS.maxProvenance - 8);
      const provenance: EvidenceCoverageV2Provenance[] = [];
      const provenanceIdByEvidenceId = new Map<string, string>();
      for (const evidenceId of orderedIds) {
        const record = byEvidenceId.get(evidenceId);
        if (record === undefined
          || (record.status !== "visible" && record.status !== "verified-retrievable")) {
          continue;
        }
        const id = `evidence-${provenance.length}`;
        provenanceIdByEvidenceId.set(evidenceId, id);
        const occurrence = {
          evidenceId: record.occurrence.evidenceId,
          sourceId: record.occurrence.sourceId,
          range: record.occurrence.range,
          category: record.occurrence.category,
          hash: record.occurrence.hash,
        };
        provenance.push(record.status === "visible" ? {
          id,
          kind: "visible-evidence",
          occurrence,
        } : {
          id,
          kind: "verified-retrieval",
          occurrence,
          retrievalHandle: record.occurrence.retrievalHandle,
        });
      }
      return { provenance, provenanceIdByEvidenceId };
    },
  };
}
