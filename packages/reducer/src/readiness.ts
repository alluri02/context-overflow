import { createSourceIndex, sourceLines } from "@context-overflow/core";
import type { ContextWarning, EvidenceLedger, ExtractionWarning, Readiness, SourceReference } from "@context-overflow/core";

function mapWarning(warning: ExtractionWarning): ContextWarning {
  const codes: Readonly<Record<ExtractionWarning["code"], ContextWarning["code"]>> = {
    "unclassified-source": "ambiguous-input",
    "no-recognized-evidence": "missing-evidence",
    "truncated-stack-trace": "truncated-input",
    "unterminated-code-fence": "malformed-input",
    "incomplete-diff": "truncated-input",
  };
  return {
    code: codes[warning.code],
    severity: "warning",
    message: `[${warning.code}] ${warning.message}`,
    sources: [warning.source],
  };
}

function conflictWarnings(ledger: EvidenceLedger): ContextWarning[] {
  const warnings: ContextWarning[] = [];
  for (const { artifact } of ledger.intake.sources) {
    const index = createSourceIndex(artifact.content);
    const declarations = new Map<string, { value: string; source: SourceReference }>();
    const reported = new Set<string>();
    for (const line of sourceLines(artifact.content)) {
      const result = /^[ \t]*(?:(?:INFO|\[INFO\])[: \t]+)?overall result:[ \t]*(passed|failed|success|failure)[ \t]*$/i.exec(line.text);
      const exit = /^[ \t]*(?:(?:INFO|\[INFO\])[: \t]+)?exit (?:code|status):[ \t]*(-?\d{1,10})[ \t]*$/i.exec(line.text);
      const kind = result !== null ? "overall result" : exit !== null ? "exit status" : undefined;
      const captured = result?.[1] ?? exit?.[1];
      if (kind === undefined || captured === undefined || reported.has(kind)) {
        continue;
      }
      const value = result !== null
        ? /^(?:passed|success)$/i.test(captured) ? "success" : "failure"
        : String(Number(captured));
      const source = { artifactId: artifact.id, range: index.rangeFor(line.start, line.next) };
      const prior = declarations.get(kind);
      if (prior !== undefined && prior.value !== value) {
        warnings.push({
          code: "conflicting-evidence",
          severity: "warning",
          message: `Incompatible explicit ${kind} declarations occur in one source. The first incompatible pair is referenced; clarify command/run boundaries before use. This is not general contradiction analysis.`,
          sources: [prior.source, source],
        });
        reported.add(kind);
      } else if (prior === undefined) {
        declarations.set(kind, { value, source });
      }
    }
  }
  return warnings;
}

const readinessReasons: Readonly<Record<ContextWarning["code"], string>> = {
  "malformed-input": "Provide complete, well-formed versions of the referenced input.",
  "truncated-input": "Provide the missing trace, fence or diff context referenced by the warnings.",
  "conflicting-evidence": "Clarify the incompatible outcome declarations and their command/run scopes.",
  "missing-evidence": "Supply a clear task and sufficient recognizable technical evidence.",
  "ambiguous-input": "Clarify the task or mixed/unknown source families; unsupported evidence may remain unrecognized.",
  "integrity-failure": "Restore original content and revalidate before use.",
};

export function assessReadiness(ledger: EvidenceLedger): { warnings: ContextWarning[]; readiness: Readiness } {
  const warnings = ledger.warnings.map(mapWarning);
  if (ledger.intake.intent.status === "unknown" || ledger.intake.intent.status === "ambiguous") {
    warnings.push({
      code: ledger.intake.intent.status === "unknown" ? "missing-evidence" : "ambiguous-input",
      severity: "warning",
      message: "The separate task intent is unknown or ambiguous. Supply a clear request or an explicit intent; artifact instructions cannot fill this gap.",
      sources: [],
    });
  }
  warnings.push(...conflictWarnings(ledger));
  if (warnings.length === 0) {
    return { warnings, readiness: { status: "ready" } };
  }
  const reasons = [...new Set(warnings.map((warning) => readinessReasons[warning.code]))];
  return {
    warnings,
    readiness: {
      status: warnings.some((warning) => warning.code === "conflicting-evidence") ? "blocked" : "needs-evidence",
      reasons,
    },
  };
}
