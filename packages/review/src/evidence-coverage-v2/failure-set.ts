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
  const failures = diagnosticSources.flatMap((diagnosticSource) =>
    diagnosticSource.failures.map((failure): MaterialFailure => ({
      failure,
      diagnosticSource,
      accessibleEvidenceIds: failure.evidenceIds.filter((id) => {
        const access = evidenceAccess.byEvidenceId.get(id)?.status;
        return access === "visible" || access === "verified-retrievable";
      }),
    })));
  return {
    failures,
    totalFailureCount: failures.length,
    includedFailureCount: failures.length,
    excludedFailureCount: 0,
    reasonCodes: failures.length === 0 ? ["no-material-failures"] : ["all-material-failures"],
  };
}
