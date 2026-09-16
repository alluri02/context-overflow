import { z } from "zod";
import type { EvidenceLedger } from "@context-overflow/core";
import { parseDiagnosticFacts } from "./diagnostics.js";

const Count = z.number().int().nonnegative().nullable();

export const CompletenessSourceSchema = z.strictObject({
  sourceId: z.string().min(1),
  sourceHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  status: z.enum(["complete", "truncated", "unknown"]),
  expectedFailureCount: Count,
  capturedFailureCount: z.number().int().nonnegative(),
  missingBlocks: z.array(z.string().min(1)).max(8),
});

export const CompletenessReportSchema = z.strictObject({
  method: z.literal("cq03-completeness-v1"),
  status: z.enum(["complete", "truncated", "unknown"]),
  sources: z.array(CompletenessSourceSchema).min(1).max(32),
});

export type CompletenessSource = z.infer<typeof CompletenessSourceSchema>;
export type CompletenessReport = z.infer<typeof CompletenessReportSchema>;

function expectedCount(text: string): { value: number; unit: "failures" | "test-files" } | null {
  const testFiles = /Test Files\s+(\d+)\s+failed/i.exec(text);
  if (testFiles?.[1] !== undefined) return { value: Number(testFiles[1]), unit: "test-files" };
  const failures = /Tests\s+(\d+)\s+failed|(?:failures?|failed)\s*[:=]\s*(\d+)/i.exec(text);
  if (failures !== null) {
    const value = failures[1] ?? failures[2];
    if (value !== undefined) return { value: Number(value), unit: "failures" };
  }
  return null;
}

export function assessCompleteness(ledger: EvidenceLedger): CompletenessReport {
  const sources = ledger.intake.sources.map(({ artifact }) => {
    const sourceWarnings = ledger.warnings.filter((warning) => warning.source.artifactId === artifact.id);
    const sourceEvidence = ledger.evidence.filter((span) => span.artifactId === artifact.id);
    const diagnostic = parseDiagnosticFacts({
      ...ledger,
      intake: { ...ledger.intake, sources: [{ ...ledger.intake.sources.find(({ artifact: candidate }) => candidate.id === artifact.id)! }] },
      evidence: sourceEvidence,
      ranking: ledger.ranking.filter((entry) => sourceEvidence.some((span) => span.id === entry.evidenceId)),
      warnings: ledger.warnings.filter((warning) => warning.source.artifactId === artifact.id),
    });
    const expected = expectedCount(artifact.content);
    const countMismatch = diagnostic.reportedFailureCount.known
      && diagnostic.reportedFailureCount.unit === "failures"
      && diagnostic.reportedFailureCount.value !== diagnostic.parsedFailureCount;
    const missingBlocks = [...new Set([
      ...sourceWarnings.filter((warning) => warning.code === "truncated-stack-trace").map(() => "truncated stack or capture block"),
      ...(/(?:output|stack|trace)\s+(?:truncated|omitted)|\.\.\.\s*\d+\s+more/i.test(artifact.content) ? ["explicit truncation marker"] : []),
      ...(countMismatch ? ["reported and captured failure counts differ"] : []),
    ])].slice(0, 8);
    const status = missingBlocks.length > 0 ? "truncated" : diagnostic.supported ? "complete" : "unknown";
    return {
      sourceId: artifact.id, sourceHash: artifact.hash, status,
      expectedFailureCount: expected?.value ?? null, capturedFailureCount: diagnostic.parsedFailureCount,
      missingBlocks,
    } satisfies CompletenessSource;
  });
  const status = sources.some((source) => source.status === "truncated") ? "truncated"
    : sources.some((source) => source.status === "unknown") ? "unknown" : "complete";
  return CompletenessReportSchema.parse({ method: "cq03-completeness-v1", status, sources });
}
