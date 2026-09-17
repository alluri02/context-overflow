import type {
  BugFixGateFacts,
  CiFailureGateFacts,
  EvidenceCoverageV2Status,
  NormalizedEvidenceCoverageV2Assessment,
} from "../contracts.js";
import type { EvidenceCoverageV2GateEvaluation } from "./types.js";

export function ciFacts(assessment: NormalizedEvidenceCoverageV2Assessment): CiFailureGateFacts {
  if (assessment.workflow !== "ci-failure" || assessment.gateFacts.workflow !== "ci-failure") {
    throw new Error("CI evidence-coverage logic requires a CI assessment.");
  }
  return assessment.gateFacts;
}

export function bugFixFacts(assessment: NormalizedEvidenceCoverageV2Assessment): BugFixGateFacts {
  if (assessment.workflow !== "bug-fix" || assessment.gateFacts.workflow !== "bug-fix") {
    throw new Error("Bug-fix evidence-coverage logic requires a bug-fix assessment.");
  }
  return assessment.gateFacts;
}

export function statusFor(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  id: string,
): EvidenceCoverageV2Status {
  const parameter = assessment.parameters.find((candidate) => candidate.id === id);
  if (parameter === undefined) {
    throw new Error(`Evidence-coverage assessment is missing parameter "${id}".`);
  }
  return parameter.status;
}

export function isUsable(status: EvidenceCoverageV2Status): boolean {
  return status === "satisfied" || status === "partial";
}

export function failedGate(
  id: string,
  label: string,
  finding: string,
  nextAction: string,
): EvidenceCoverageV2GateEvaluation {
  return { id, label, finding, nextAction };
}
