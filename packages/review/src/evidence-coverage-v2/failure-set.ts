import type {
  OriginalDiagnosticFailure,
  OriginalDiagnosticSource,
  OptimizationResult,
} from "@context-overflow/core";
import type { EvidenceAccess } from "./evidence-access.js";

export interface MaterialFailure {
  readonly failure: OriginalDiagnosticFailure;
  readonly diagnosticSource: OriginalDiagnosticSource;
  readonly accessibleEvidenceIds: readonly string[];
}

export interface CombinedFailureSet {
  readonly failures: readonly MaterialFailure[];
  readonly totalFailureCount: number;
  readonly includedFailureCount: number;
  readonly excludedFailureCount: number;
  readonly reasonCodes: readonly string[];
}

export function createCombinedFailureSet(
  optimization: OptimizationResult,
  evidenceAccess: EvidenceAccess,
): CombinedFailureSet {
  const diagnosticSources = optimization.originalAnalysis.projection?.diagnostics.sources ?? [];
  const parsedFailures = diagnosticSources.flatMap((diagnosticSource) =>
    diagnosticSource.failures.map((failure): MaterialFailure => ({
      failure,
      diagnosticSource,
      accessibleEvidenceIds: failure.evidenceIds.filter((id) => {
        const access = evidenceAccess.byEvidenceId.get(id)?.status;
        return access === "visible" || access === "verified-retrievable";
      }),
    })));
  const uniqueFailures = new Map<string, MaterialFailure>();
  for (const material of parsedFailures) {
    const signature = JSON.stringify({
      sourceId: material.failure.sourceId,
      messages: material.failure.messages,
      exceptionTypes: material.failure.exceptionTypes,
      assertions: material.failure.assertions,
      frames: material.failure.frames,
      nestedCauses: material.failure.nestedCauses,
    });
    if (!uniqueFailures.has(signature)) uniqueFailures.set(signature, material);
  }
  const failures = [...uniqueFailures.values()];
  const excludedFailureCount = diagnosticSources.reduce((total, source) => {
    if (!source.reportedFailureCount.known
      || source.reportedFailureCount.unit !== "failures"
      || source.reportedFailureCount.value === null) {
      return total;
    }
    return total + Math.max(0, source.reportedFailureCount.value - source.parsedFailureCount);
  }, 0);
  return {
    failures,
    totalFailureCount: failures.length + excludedFailureCount,
    includedFailureCount: failures.length,
    excludedFailureCount,
    reasonCodes: failures.length === 0
      ? ["no-material-failures"]
      : excludedFailureCount > 0
        ? ["reported-failures-not-fully-parsed"]
        : parsedFailures.length > failures.length
          ? ["all-distinct-material-failures"]
          : ["all-material-failures"],
  };
}
