import { z } from "zod";
import {
  EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE,
  EVIDENCE_COVERAGE_V2_LIMITS,
  EvidenceCoverageV2GateFailureSchema,
  EvidenceCoverageV2GateFactsSchema,
  EvidenceCoverageV2IdentitySchema,
  EvidenceCoverageV2IntegritySchema,
  EvidenceCoverageV2ParameterResultSchema,
  EvidenceCoverageV2UnavailableSchema,
  EvidenceCoverageV2WorkflowSchema,
  NormalizedEvidenceCoverageV2AssessmentSchema,
} from "./contracts.js";
import type {
  EvidenceCoverageV2GateFailure,
  NormalizedEvidenceCoverageV2Assessment,
} from "./contracts.js";
import { evidenceCoverageV2Registry } from "./profiles.js";
import type { EvidenceCoverageV2Registry } from "./registry.js";
import { coverageMeetsThreshold, scoreEvidenceCoverageV2 } from "./score.js";

export const EVIDENCE_COVERAGE_V2_UNCERTAINTY =
  "Evidence coverage measures required evidence availability, not model success probability, change correctness, test success, or regression safety." as const;

const ThresholdsSchema = z.strictObject({
  sufficient: z.number().int().min(1).max(100),
  partial: z.number().int().min(0).max(99),
});

const EvidenceCoverageV2AvailableShapeSchema = z.strictObject({
  method: z.literal("evidence-coverage-v2"),
  schemaVersion: z.literal(2),
  status: z.literal("available"),
  workflow: EvidenceCoverageV2WorkflowSchema,
  identity: EvidenceCoverageV2IdentitySchema,
  integrity: EvidenceCoverageV2IntegritySchema,
  gateFacts: EvidenceCoverageV2GateFactsSchema,
  thresholds: ThresholdsSchema,
  coverage: z.number().min(0).max(100),
  verdict: z.enum(["invalid", "insufficient", "partial", "sufficient"]),
  shadowAction: z.enum(["block", "caution", "proceed"]),
  proposedExitCode: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  parameters: z.array(EvidenceCoverageV2ParameterResultSchema)
    .min(1)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxParameters),
  failedGates: z.array(EvidenceCoverageV2GateFailureSchema)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxGateFailures),
  hasConflicts: z.boolean(),
  uncertainty: z.literal(EVIDENCE_COVERAGE_V2_UNCERTAINTY),
  authority: z.literal(EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE),
});

export type EvidenceCoverageV2Available = z.infer<typeof EvidenceCoverageV2AvailableShapeSchema>;

function failedGates(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  registry: EvidenceCoverageV2Registry,
): EvidenceCoverageV2GateFailure[] {
  return registry.profile(assessment.workflow).mandatoryGates
    .map((gate) => gate.evaluate(assessment))
    .filter((failure): failure is EvidenceCoverageV2GateFailure => failure !== null);
}

function buildEvidenceCoverageV2Report(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  registry: EvidenceCoverageV2Registry,
): EvidenceCoverageV2Available {
  const profile = registry.profile(assessment.workflow);
  const score = scoreEvidenceCoverageV2(assessment, registry);
  const gates = failedGates(assessment, registry);
  let verdict: EvidenceCoverageV2Available["verdict"];
  if (assessment.integrity.status === "failed") {
    verdict = "invalid";
  } else if (gates.length > 0) {
    verdict = "insufficient";
  } else {
    const numerical = coverageMeetsThreshold(score, profile.thresholds.sufficient)
      ? "sufficient"
      : coverageMeetsThreshold(score, profile.thresholds.partial) ? "partial" : "insufficient";
    verdict = profile.capVerdict?.(assessment, numerical) ?? numerical;
  }
  const shadowAction = verdict === "sufficient" ? "proceed" : verdict === "partial" ? "caution" : "block";
  const proposedExitCode = verdict === "invalid" ? 3 : verdict === "insufficient" ? 2 : 0;
  return {
    method: "evidence-coverage-v2",
    schemaVersion: 2,
    status: "available",
    workflow: assessment.workflow,
    identity: assessment.identity,
    integrity: assessment.integrity,
    gateFacts: assessment.gateFacts,
    thresholds: profile.thresholds,
    coverage: score.coverage,
    verdict,
    shadowAction,
    proposedExitCode,
    parameters: [...score.parameters],
    failedGates: gates,
    hasConflicts: score.hasConflicts,
    uncertainty: EVIDENCE_COVERAGE_V2_UNCERTAINTY,
    authority: EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE,
  };
}

function assessmentFromReport(report: EvidenceCoverageV2Available): NormalizedEvidenceCoverageV2Assessment {
  return NormalizedEvidenceCoverageV2AssessmentSchema.parse({
    method: "evidence-coverage-assessment-v2",
    schemaVersion: 2,
    workflow: report.workflow,
    identity: report.identity,
    integrity: report.integrity,
    gateFacts: report.gateFacts,
    parameters: report.parameters.map((parameter) => ({
      id: parameter.id,
      status: parameter.status,
      supportingEvidenceIds: parameter.supportingEvidenceIds,
      finding: parameter.finding,
      nextAction: parameter.nextAction,
    })),
  });
}

export function createEvidenceCoverageV2AvailableSchema(registry: EvidenceCoverageV2Registry) {
  return EvidenceCoverageV2AvailableShapeSchema.superRefine((report, context) => {
    try {
      const expected = buildEvidenceCoverageV2Report(assessmentFromReport(report), registry);
      if (JSON.stringify(expected) !== JSON.stringify(report)) {
        context.addIssue({
          code: "custom",
          message: "Evidence Coverage v2 derived weights, score, gates, verdict, or action are inconsistent.",
        });
      }
    } catch (error) {
      context.addIssue({
        code: "custom",
        message: error instanceof Error ? error.message : "Evidence Coverage v2 report is inconsistent.",
      });
    }
  });
}

export const EvidenceCoverageV2AvailableSchema =
  createEvidenceCoverageV2AvailableSchema(evidenceCoverageV2Registry);

export type EvidenceCoverageV2Report = z.infer<typeof EvidenceCoverageV2AvailableSchema>;

export function createEvidenceCoverageV2ProjectionSchema(registry: EvidenceCoverageV2Registry) {
  return z.union([
    EvidenceCoverageV2UnavailableSchema,
    createEvidenceCoverageV2AvailableSchema(registry),
  ]);
}

export const EvidenceCoverageV2ProjectionSchema =
  createEvidenceCoverageV2ProjectionSchema(evidenceCoverageV2Registry);
export type EvidenceCoverageV2Projection = z.infer<typeof EvidenceCoverageV2ProjectionSchema>;

export function unavailableEvidenceCoverageV2(
  reason: z.infer<typeof EvidenceCoverageV2UnavailableSchema>["reason"] = "optimizer-assessment-not-provided",
): z.infer<typeof EvidenceCoverageV2UnavailableSchema> {
  return EvidenceCoverageV2UnavailableSchema.parse({
    method: "evidence-coverage-v2",
    schemaVersion: 2,
    status: "unavailable",
    reason,
    authority: EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE,
  });
}

export function decideEvidenceCoverageV2(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  registry: EvidenceCoverageV2Registry = evidenceCoverageV2Registry,
): EvidenceCoverageV2Report {
  const report = buildEvidenceCoverageV2Report(
    NormalizedEvidenceCoverageV2AssessmentSchema.parse(assessment),
    registry,
  );
  return createEvidenceCoverageV2AvailableSchema(registry).parse(report);
}
