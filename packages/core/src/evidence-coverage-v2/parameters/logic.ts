import type {
  EvidenceCoverageV2FailureCoverageRecord,
  EvidenceCoverageV2ParameterAssessment,
  EvidenceCoverageV2ParameterId,
  EvidenceCoverageV2Provenance,
  EvidenceCoverageV2ProvenanceKind,
  EvidenceCoverageV2Status,
  NormalizedEvidenceCoverageV2Assessment,
} from "../contracts.js";
import {
  EVIDENCE_COVERAGE_V2_LIMITS,
  EvidenceCoverageV2ParameterAssessmentSchema,
} from "../contracts.js";
import { evaluateEvidenceCoverageStatus } from "./status.js";
import type { EvidenceCoverageV2ParameterEvaluation } from "./types.js";

function provenanceFor(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  ids: readonly string[],
): EvidenceCoverageV2Provenance[] {
  const byId = new Map(assessment.provenance.map((provenance) => [provenance.id, provenance]));
  return ids.map((id) => {
    const provenance = byId.get(id);
    if (provenance === undefined) {
      throw new Error(`Verified fact references unknown provenance "${id}".`);
    }
    return provenance;
  });
}

export function provenanceOfKind<K extends EvidenceCoverageV2ProvenanceKind>(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  ids: readonly string[],
  kind: K,
): Extract<EvidenceCoverageV2Provenance, { kind: K }>[] {
  return provenanceFor(assessment, ids)
    .filter((provenance): provenance is Extract<EvidenceCoverageV2Provenance, { kind: K }> =>
      provenance.kind === kind);
}

export function evaluateVerifiedParameter(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  input: {
    readonly id: EvidenceCoverageV2ParameterId;
    readonly status: EvidenceCoverageV2Status;
    readonly provenanceIds: readonly string[];
    readonly requiredSupport?: readonly (readonly EvidenceCoverageV2ProvenanceKind[])[];
    readonly finding: string;
    readonly nextAction: string | null;
  },
): EvidenceCoverageV2ParameterEvaluation {
  const provenance = provenanceFor(assessment, input.provenanceIds);
  if (input.status === "satisfied" || input.status === "partial") {
    for (const allowedKinds of input.requiredSupport ?? []) {
      if (!provenance.some(({ kind }) => allowedKinds.includes(kind))) {
        throw new Error(
          `Positive parameter "${input.id}" is not grounded by required verified provenance (${allowedKinds.join(" or ")}).`,
        );
      }
    }
  }
  const supportingEvidenceIds = [...new Set(provenance.flatMap((item) =>
    item.kind === "visible-evidence" || item.kind === "verified-retrieval"
      ? [item.occurrence.evidenceId]
      : item.kind === "authorized-source-resolution" ? item.diagnosticEvidenceIds : []))]
    .slice(0, EVIDENCE_COVERAGE_V2_LIMITS.maxCitationsPerParameter);
  const parameter: EvidenceCoverageV2ParameterAssessment =
    EvidenceCoverageV2ParameterAssessmentSchema.parse({
      id: input.id,
      status: input.status,
      supportingProvenanceIds: [...input.provenanceIds],
      supportingEvidenceIds,
      finding: input.finding,
      nextAction: input.nextAction,
    });
  return evaluateEvidenceCoverageStatus(parameter);
}

export function usable(status: EvidenceCoverageV2Status): boolean {
  return status === "satisfied" || status === "partial";
}

export function aggregateFailureCoverage(
  records: readonly EvidenceCoverageV2FailureCoverageRecord[],
): Exclude<EvidenceCoverageV2Status, "not-applicable"> {
  if (records.some(({ status }) => status === "conflicting")) {
    return "conflicting";
  }
  if (records.length === 0 || records.every(({ status }) => status === "absent")) {
    return "absent";
  }
  if (records.every(({ status }) => status === "satisfied")) {
    return "satisfied";
  }
  return "partial";
}
