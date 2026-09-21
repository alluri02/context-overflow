import type {
  EvidenceCoverageV2GateFailure,
  EvidenceCoverageV2ParameterResult,
  NormalizedEvidenceCoverageV2Assessment,
} from "../contracts.js";

export interface EvidenceCoverageV2GateContext {
  readonly assessment: NormalizedEvidenceCoverageV2Assessment;
  readonly parameters: ReadonlyMap<string, EvidenceCoverageV2ParameterResult>;
}

export interface EvidenceCoverageV2MandatoryGate {
  readonly id: string;
  readonly label: string;
  evaluate(context: EvidenceCoverageV2GateContext): EvidenceCoverageV2GateFailure | null;
}

export function failedGate(
  id: string,
  label: string,
  finding: string,
  nextAction: string,
): EvidenceCoverageV2GateFailure {
  return { id, label, finding, nextAction };
}

export function statusOf(
  context: EvidenceCoverageV2GateContext,
  id: string,
): EvidenceCoverageV2ParameterResult["status"] {
  const parameter = context.parameters.get(id);
  if (parameter === undefined) {
    throw new Error(`Gate policy is missing evaluated parameter "${id}".`);
  }
  return parameter.status;
}

export function usableStatus(context: EvidenceCoverageV2GateContext, id: string): boolean {
  const status = statusOf(context, id);
  return status === "satisfied" || status === "partial";
}
