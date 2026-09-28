import { z } from "zod";
import type { ContextWarning, EvidenceSpan, Readiness, TransformationRecord } from "./contracts.js";
import type { SufficiencyReport } from "./sufficiency.js";
import type { MissingFactsReport } from "./missing-facts.js";
import type { RepetitionFacts } from "./repetition.js";
import type { SourceMatchesReport } from "./source-matches.js";

export const DeveloperSignalIdSchema = z.enum(["CQ-01", "CQ-02", "CQ-03", "CQ-04", "CQ-05", "CQ-06", "CQ-07"]);
export type DeveloperSignalId = z.infer<typeof DeveloperSignalIdSchema>;

export const DeveloperSignalStatusSchema = z.enum(["present", "partial", "absent", "not-applicable"]);
export type DeveloperSignalStatus = z.infer<typeof DeveloperSignalStatusSchema>;

export const DeveloperSignalSchema = z.strictObject({
  id: DeveloperSignalIdSchema,
  label: z.string().min(1),
  status: DeveloperSignalStatusSchema,
  finding: z.string().min(1),
});

export const DeveloperSignalMatrixSchema = z.strictObject({
  method: z.literal("developer-signals-v1"),
  signals: z.array(DeveloperSignalSchema).length(7),
});

export type DeveloperSignal = z.infer<typeof DeveloperSignalSchema>;
export type DeveloperSignalMatrix = z.infer<typeof DeveloperSignalMatrixSchema>;

interface SignalInput {
  readonly sufficiency: SufficiencyReport;
  readonly evidence: readonly EvidenceSpan[];
  readonly warnings: readonly ContextWarning[];
  readonly transformations: readonly TransformationRecord[];
  readonly readiness: Readiness;
  readonly sourceCount: number;
  readonly sourceMatches?: SourceMatchesReport;
  readonly repetitionFacts?: RepetitionFacts;
  readonly missingFactsReport?: MissingFactsReport;
  readonly freshnessStatus?: "match" | "mismatch" | "unknown";
  readonly hasCurrentBinding?: boolean;
}

const LABELS: Readonly<Record<DeveloperSignalId, string>> = {
  "CQ-01": "Source-aware paste/source match",
  "CQ-02": "Distinct diagnostic failures",
  "CQ-03": "Evidence completeness",
  "CQ-04": "Safe repetition",
  "CQ-05": "Task-focused scoped reduction",
  "CQ-06": "Specific missing facts",
  "CQ-07": "Freshness snapshot",
};

function signal(id: DeveloperSignalId, status: DeveloperSignalStatus, finding: string): DeveloperSignal {
  return { id, label: LABELS[id], status, finding };
}

export function deriveDeveloperSignals(input: SignalInput): DeveloperSignalMatrix {
  const pathEvidence = input.evidence.filter((span) => span.category === "path");
  const namedMissing = input.sufficiency.namedButAbsent.length;
  const sourceAware = input.sourceMatches === undefined
    ? input.sourceCount > 0 && pathEvidence.length > 0
    : input.sourceMatches.status !== "none";
  // Distinct files that each match a pasted block exactly are not an ambiguous association.
  const exactMatches = input.sourceMatches?.exactContentMatches.length ?? 0;
  const diagnosticEvidence = input.evidence.filter((span) =>
    span.category === "error-message" || span.category === "failing-test");
  const repetition = input.repetitionFacts?.groups ?? input.transformations.filter((record) => record.operation === "collapse-repetition");
  const scoped = input.transformations.filter((record) => record.operation === "scope-omission");
  const incomplete = input.warnings.some((warning) => warning.code === "truncated-input")
    || input.readiness.status === "needs-evidence";
  const missingFacts = input.missingFactsReport?.facts ?? input.sufficiency.requirements.filter((requirement) => requirement.status !== "present");
  const freshnessStatus = input.freshnessStatus;

  return {
    method: "developer-signals-v1",
    signals: [
      signal("CQ-01",
        exactMatches > 0 ? (namedMissing === 0 ? "present" : "partial")
          : input.sourceMatches?.status === "ambiguous" ? "partial" : sourceAware ? (namedMissing === 0 ? "present" : "partial") : "absent",
        exactMatches > 0
          ? exactMatches === 1
            ? "1 pasted block exactly matches a supplied source file."
            : `${exactMatches} pasted blocks exactly match supplied source files.`
          : input.sourceMatches?.status === "ambiguous" ? "Multiple configured source artifacts match protected path evidence; no source was selected." : sourceAware ? "Protected path evidence matches configured source artifacts under the exact matching policy." : "No exact configured source match is available in this preparation."),
      signal("CQ-02", diagnosticEvidence.length > 1 ? "present" : diagnosticEvidence.length === 1 ? "partial" : "absent",
        diagnosticEvidence.length > 0 ? `${diagnosticEvidence.length} diagnostic signal${diagnosticEvidence.length === 1 ? "" : "s"} extracted; parser-specific failure grouping is not asserted.` : "No distinct diagnostic failure signal was extracted."),
      signal("CQ-03", incomplete ? (input.warnings.some((warning) => warning.code === "truncated-input") ? "absent" : "partial") : "present",
        incomplete ? "The captured evidence declares missing or truncated context." : "No canonical truncation or missing-evidence warning is present."),
      signal("CQ-04", repetition.length > 0 ? "present" : "not-applicable",
        repetition.length > 0 ? `${repetition.length} repetition fact${repetition.length === 1 ? "" : "s"} is recorded with retrieval provenance.` : "No repeated block required reduction."),
      signal("CQ-05", scoped.length > 0 ? "present" : "not-applicable",
        scoped.length > 0 ? `${scoped.length} scoped omission${scoped.length === 1 ? "" : "s"} is recorded with exact ranges.` : "No scoped reduction was requested."),
      signal("CQ-06", missingFacts.length > 0 ? "present" : "not-applicable",
        missingFacts.length > 0 ? `${missingFacts.length} missing evidence requirement${missingFacts.length === 1 ? "" : "s"} is named in the sufficiency report.` : "No specific missing fact is currently identified."),
      signal("CQ-07",
        freshnessStatus === "mismatch" ? "absent"
          : freshnessStatus === "unknown" ? "partial"
            : input.hasCurrentBinding === undefined ? "not-applicable" : input.hasCurrentBinding ? "present" : "absent",
        freshnessStatus === "mismatch"
          ? "An authorized source comparison found that the captured source is not current."
          : freshnessStatus === "unknown"
            ? "No authorized current-source comparison is recorded for this review."
            : input.hasCurrentBinding === undefined
              ? "No review binding was supplied for this standalone preparation."
              : input.hasCurrentBinding
                ? "The receipt binding was checked against exact package and payload digests."
                : "The receipt binding is stale and must be refreshed."),
    ],
  };
}