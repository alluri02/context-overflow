import {
  NormalizedEvidenceCoverageV2AssessmentSchema,
  evidenceCoverageV2Registry,
} from "@context-overflow/core/evidence-coverage-v2";
import type {
  EvidenceCoverageV2BindingContext,
  EvidenceCoverageV2GateFacts,
  EvidenceCoverageV2Status,
  EvidenceCoverageV2Workflow,
  NormalizedEvidenceCoverageV2Assessment,
} from "@context-overflow/core/evidence-coverage-v2";
import type { ValidatedReview } from "@context-overflow/review";
import { evidenceCoverageV2ContextFor } from "@context-overflow/review";

export const satisfiedCiFacts = {
  workflow: "ci-failure",
  concreteFailurePresent: true,
  targetInvestigationIdentified: true,
  failureLocusIdentified: true,
  criticalEvidenceComplete: true,
  failureSequenceReconstructable: true,
  criticalConflictsResolved: true,
  rootCauseRequested: false,
  causalEvidenceSupportsRootCause: true,
} as const;

export const satisfiedBugFixFacts = {
  workflow: "bug-fix",
  observedFailurePresent: true,
  causalConnectionSupported: true,
  primaryFailurePointDerived: true,
  primaryFailurePointResolution: "unique-readable",
  sourceRevision: "compatible",
  relevantSourceInspectable: true,
  dependencyAvailability: "available",
  criticalConflictsResolved: true,
} as const;

export function coverageAssessmentForReview(
  review: ValidatedReview,
  workflow: EvidenceCoverageV2Workflow = "ci-failure",
  statuses: Readonly<Record<string, EvidenceCoverageV2Status>> = {},
  gateFacts: EvidenceCoverageV2GateFacts = workflow === "ci-failure" ? satisfiedCiFacts : satisfiedBugFixFacts,
): NormalizedEvidenceCoverageV2Assessment {
  return coverageAssessmentForContext(evidenceCoverageV2ContextFor(review), workflow, statuses, gateFacts);
}

export function coverageAssessmentForContext(
  context: EvidenceCoverageV2BindingContext,
  workflow: EvidenceCoverageV2Workflow = "ci-failure",
  statuses: Readonly<Record<string, EvidenceCoverageV2Status>> = {},
  gateFacts: EvidenceCoverageV2GateFacts = workflow === "ci-failure" ? satisfiedCiFacts : satisfiedBugFixFacts,
): NormalizedEvidenceCoverageV2Assessment {
  const firstEvidenceId = context.evidenceIds[0];
  return NormalizedEvidenceCoverageV2AssessmentSchema.parse({
    method: "evidence-coverage-assessment-v2",
    schemaVersion: 2,
    workflow,
    identity: context.identity,
    integrity: { status: "validated" },
    parameters: evidenceCoverageV2Registry.profile(workflow).parameters.map(({ id }, index) => ({
      id,
      status: statuses[id] ?? "satisfied",
      supportingEvidenceIds: index === 0 && firstEvidenceId !== undefined ? [firstEvidenceId] : [],
      finding: `Synthetic finding for ${id}.`,
      nextAction: statuses[id] === "satisfied" || statuses[id] === undefined
        ? null
        : `Synthetic next action for ${id}.`,
    })),
    gateFacts,
  });
}
