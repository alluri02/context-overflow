import { EvidenceLedgerSchema, ExtractionInputSchema } from "@context-overflow/core";
import type { EvidenceCategory, EvidenceLedger, EvidencePriority, EvidenceSpan, IntakeOutput, Intent } from "@context-overflow/core";
import { extractSource } from "./blocks.js";
import { Collector } from "./collector.js";
import type { Budget } from "./collector.js";

export { EvidenceLimitError } from "./collector.js";
export { parseDiagnosticFacts, DiagnosticFactsSchema, DiagnosticFailureSchema } from "./diagnostics.js";
export type { DiagnosticFacts, DiagnosticFailure } from "./diagnostics.js";
export { assessCompleteness, CompletenessReportSchema, CompletenessSourceSchema } from "./completeness.js";
export type { CompletenessReport, CompletenessSource } from "./completeness.js";
export { analyzeOriginalSources } from "./pipeline-analysis.js";
export type { OriginalAnalysisInput, PipelineAnalysis } from "./pipeline-analysis.js";

const basePriority: Readonly<Record<EvidenceCategory, number>> = {
  "error-message": 95, "exception-type": 90, "stack-frame": 85, "failing-test": 95,
  path: 75, "line-number": 70, timestamp: 60, identifier: 75, version: 65,
  command: 80, code: 80, diff: 80,
};

const intentPriority: Readonly<Record<Intent, Partial<Record<EvidenceCategory, number>>>> = {
  diagnose: { "error-message": 100, "failing-test": 100, "exception-type": 95, "stack-frame": 95 },
  explain: { "exception-type": 100, "stack-frame": 95, code: 95 },
  summarize: { timestamp: 90, "error-message": 100, "failing-test": 100 },
  review: { diff: 100, code: 100, path: 90 },
  implement: { code: 100, diff: 95, command: 90 },
};

function priorityFor(span: EvidenceSpan, intent: Intent | null): EvidencePriority {
  return {
    evidenceId: span.id,
    priority: (intent === null ? undefined : intentPriority[intent][span.category]) ?? basePriority[span.category],
    reason: intent === null
      ? "Default deterministic category priority; no intent is selected. Every occurrence remains protected."
      : `Deterministic ${intent} category priority, not a probability or diagnosis. Every occurrence remains protected.`,
  };
}

export interface EvidenceExtractionOptions {
  readonly preserveOutcomeDeclarations?: boolean;
}

export function extractEvidence(input: IntakeOutput, options: EvidenceExtractionOptions = {}): EvidenceLedger {
  const intake = ExtractionInputSchema.parse(input);
  const evidence: EvidenceSpan[] = [];
  const warnings: EvidenceLedger["warnings"] = [];
  const budget: Budget = { spans: 0, bytes: 0, warnings: 0 };
  for (const source of intake.sources) {
    const collector = new Collector(source, budget);
    extractSource(collector, options.preserveOutcomeDeclarations === true);
    if (source.classification.status !== "recognized") {
      collector.warn(0, source.artifact.content.length, "unclassified-source",
        "The source family is mixed or unknown. All extractors still scan its original content; unsupported evidence may remain unrecognized.");
    }
    if (collector.count === 0) {
      collector.warn(0, source.artifact.content.length, "no-recognized-evidence",
        "No supported technical evidence was recognized. The original source is retained; this is not a completeness or readiness assessment.");
    }
    for (const span of collector.finish()) {
      evidence.push(span);
    }
    for (const warning of collector.warnings) {
      warnings.push(warning);
    }
  }
  return EvidenceLedgerSchema.parse({
    schemaVersion: 1,
    method: "deterministic-v1",
    intake,
    evidence,
    ranking: evidence.map((span) => priorityFor(span, intake.intent.intent)),
    warnings,
  });
}
