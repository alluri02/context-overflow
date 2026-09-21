import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { hashText } from "../source.js";
import {
  EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE,
  EVIDENCE_COVERAGE_V2_LIMITS,
  EvidenceCoverageV2GateFailureSchema,
  EvidenceCoverageV2EvidenceSetBindingSchema,
  EvidenceCoverageV2IdentitySchema,
  EvidenceCoverageV2IntegritySchema,
  EvidenceCoverageV2ParameterResultSchema,
  EvidenceCoverageV2ProvenanceSchema,
  EvidenceCoverageV2UnavailableSchema,
  EvidenceCoverageV2VerifiedFactsSchema,
  EvidenceCoverageV2WorkflowSchema,
  NormalizedEvidenceCoverageV2AssessmentSchema,
} from "./contracts.js";
import type {
  EvidenceCoverageV2GateFailure,
  EvidenceCoverageV2ParameterResult,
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

const EvidenceCoverageV2ReportCommonShape = {
  method: z.literal("evidence-coverage-v2"),
  schemaVersion: z.literal(2),
  workflow: EvidenceCoverageV2WorkflowSchema,
  identity: EvidenceCoverageV2IdentitySchema,
  integrity: EvidenceCoverageV2IntegritySchema,
  evidenceSet: EvidenceCoverageV2EvidenceSetBindingSchema,
  provenance: z.array(EvidenceCoverageV2ProvenanceSchema)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxProvenance),
  facts: EvidenceCoverageV2VerifiedFactsSchema,
  assessmentDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  reportDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  thresholds: ThresholdsSchema,
  uncertainty: z.literal(EVIDENCE_COVERAGE_V2_UNCERTAINTY),
  authority: z.literal(EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE),
} as const;

const EvidenceCoverageV2AvailableShapeSchema = z.strictObject({
  ...EvidenceCoverageV2ReportCommonShape,
  status: z.literal("available"),
  coverage: z.number().min(0).max(100),
  verdict: z.enum(["insufficient", "partial", "sufficient"]),
  action: z.enum(["block", "caution", "proceed"]),
  proposedExitCode: z.union([z.literal(0), z.literal(2)]),
  parameters: z.array(EvidenceCoverageV2ParameterResultSchema)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxParameters),
  failedGates: z.array(EvidenceCoverageV2GateFailureSchema)
    .max(EVIDENCE_COVERAGE_V2_LIMITS.maxGateFailures),
  hasConflicts: z.boolean(),
});

export type EvidenceCoverageV2Available = z.infer<typeof EvidenceCoverageV2AvailableShapeSchema>;

const EvidenceCoverageV2InvalidShapeSchema = z.strictObject({
  ...EvidenceCoverageV2ReportCommonShape,
  status: z.literal("invalid"),
  coverage: z.null(),
  verdict: z.literal("invalid"),
  action: z.literal("block"),
  proposedExitCode: z.literal(3),
  parameters: z.tuple([]),
  failedGates: z.tuple([]),
  hasConflicts: z.literal(false),
});
export type EvidenceCoverageV2Invalid = z.infer<typeof EvidenceCoverageV2InvalidShapeSchema>;
export type EvidenceCoverageV2Report = EvidenceCoverageV2Available | EvidenceCoverageV2Invalid;

function failedGates(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  parameters: readonly EvidenceCoverageV2ParameterResult[],
  registry: EvidenceCoverageV2Registry,
): EvidenceCoverageV2GateFailure[] {
  const byId = new Map(parameters.map((parameter) => [parameter.id, parameter]));
  return registry.profile(assessment.workflow).mandatoryGates
    .map((gate) => gate.evaluate({ assessment, parameters: byId }))
    .filter((failure): failure is EvidenceCoverageV2GateFailure => failure !== null);
}

function buildEvidenceCoverageV2Report(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  registry: EvidenceCoverageV2Registry,
): EvidenceCoverageV2Report {
  const profile = registry.profile(assessment.workflow);
  if (assessment.integrity.status === "failed") {
    const assessmentDigest = hashText(JSON.stringify(assessment));
    const withoutReportDigest = {
      method: "evidence-coverage-v2" as const,
      schemaVersion: 2 as const,
      status: "invalid" as const,
      workflow: assessment.workflow,
      identity: assessment.identity,
      integrity: assessment.integrity,
      evidenceSet: assessment.evidenceSet,
      provenance: assessment.provenance,
      facts: assessment.facts,
      assessmentDigest,
      thresholds: profile.thresholds,
      coverage: null,
      verdict: "invalid" as const,
      action: "block" as const,
      proposedExitCode: 3 as const,
      parameters: [] as const,
      failedGates: [] as const,
      hasConflicts: false,
      uncertainty: EVIDENCE_COVERAGE_V2_UNCERTAINTY,
      authority: EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE,
    };
    return EvidenceCoverageV2InvalidShapeSchema.parse({
      ...withoutReportDigest,
      reportDigest: hashText(JSON.stringify(withoutReportDigest)),
    });
  }
  const score = scoreEvidenceCoverageV2(assessment, registry);
  const gates = failedGates(assessment, score.parameters, registry);
  let verdict: EvidenceCoverageV2Available["verdict"];
  if (gates.length > 0) {
    verdict = "insufficient";
  } else {
    const numerical = coverageMeetsThreshold(score, profile.thresholds.sufficient)
      ? "sufficient"
      : coverageMeetsThreshold(score, profile.thresholds.partial) ? "partial" : "insufficient";
    const parameters = new Map(score.parameters.map((parameter) => [parameter.id, parameter]));
    verdict = profile.capVerdict?.(assessment, parameters, numerical) ?? numerical;
  }
  const action: EvidenceCoverageV2Available["action"] =
    verdict === "sufficient" ? "proceed"
      : verdict === "partial" ? "caution" : "block";
  const proposedExitCode: EvidenceCoverageV2Available["proposedExitCode"] =
    verdict === "insufficient" ? 2 : 0;
  const assessmentDigest = hashText(JSON.stringify(assessment));
  const withoutReportDigest = {
    method: "evidence-coverage-v2" as const,
    schemaVersion: 2 as const,
    status: "available" as const,
    workflow: assessment.workflow,
    identity: assessment.identity,
    integrity: assessment.integrity,
    evidenceSet: assessment.evidenceSet,
    provenance: assessment.provenance,
    facts: assessment.facts,
    assessmentDigest,
    thresholds: profile.thresholds,
    coverage: score.coverage,
    verdict,
    action,
    proposedExitCode,
    parameters: [...score.parameters],
    failedGates: gates,
    hasConflicts: score.hasConflicts,
    uncertainty: EVIDENCE_COVERAGE_V2_UNCERTAINTY,
    authority: EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE,
  };
  return {
    ...withoutReportDigest,
    reportDigest: hashText(JSON.stringify(withoutReportDigest)),
  };
}

function assessmentFromReport(
  report: EvidenceCoverageV2Report,
): NormalizedEvidenceCoverageV2Assessment {
  return NormalizedEvidenceCoverageV2AssessmentSchema.parse({
    method: "evidence-coverage-facts-v2",
    schemaVersion: 2,
    workflow: report.workflow,
    identity: report.identity,
    integrity: report.integrity,
    evidenceSet: report.evidenceSet,
    provenance: report.provenance,
    facts: report.facts,
  });
}

export function createEvidenceCoverageV2AvailableSchema(registry: EvidenceCoverageV2Registry) {
  return z.union([
    EvidenceCoverageV2AvailableShapeSchema,
    EvidenceCoverageV2InvalidShapeSchema,
  ]).superRefine((report, context) => {
    try {
      const expected = buildEvidenceCoverageV2Report(assessmentFromReport(report), registry);
      if (!isDeepStrictEqual(expected, report)) {
        context.addIssue({
          code: "custom",
          message: "Evidence Coverage v2 facts, digests, weights, score, gates, verdict, or action are inconsistent.",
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
export const EvidenceCoverageV2ReportSchema = EvidenceCoverageV2AvailableSchema;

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
  reason: z.infer<typeof EvidenceCoverageV2UnavailableSchema>["reason"] =
  "optimizer-assessment-missing",
): z.infer<typeof EvidenceCoverageV2UnavailableSchema> {
  return Object.freeze(EvidenceCoverageV2UnavailableSchema.parse({
    method: "evidence-coverage-v2",
    schemaVersion: 2,
    status: "unavailable",
    reason,
    authority: EVIDENCE_COVERAGE_V2_AUTHORITY_NOTICE,
  }));
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

export function decideEvidenceCoverageV2(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  registry: EvidenceCoverageV2Registry = evidenceCoverageV2Registry,
): EvidenceCoverageV2Report {
  const report = buildEvidenceCoverageV2Report(
    NormalizedEvidenceCoverageV2AssessmentSchema.parse(assessment),
    registry,
  );
  return deepFreeze(createEvidenceCoverageV2AvailableSchema(registry).parse(report));
}
