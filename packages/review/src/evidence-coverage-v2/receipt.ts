import {
  EVIDENCE_COVERAGE_V2_LIMITS,
  EvidenceCoverageV2IdentitySchema,
  HashSchema,
  IdentifierSchema,
  type EvidenceCoverageV2Report,
} from "@context-overflow/core";
import { z } from "zod";

export const EvidenceCoverageReceiptSchema = z.strictObject({
  method: z.literal("evidence-coverage-v2"),
  schemaVersion: z.literal(2),
  status: z.enum(["available", "invalid"]),
  workflow: z.enum(["ci-failure", "bug-fix"]),
  identity: EvidenceCoverageV2IdentitySchema,
  coverage: z.number().min(0).max(100).nullable(),
  verdict: z.enum(["invalid", "insufficient", "partial", "sufficient"]),
  action: z.enum(["block", "caution", "proceed"]),
  proposedExitCode: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  parameters: z.array(z.strictObject({
    id: IdentifierSchema,
    label: z.string().min(1),
    status: z.enum(["satisfied", "partial", "absent", "conflicting", "not-applicable"]),
    baseWeight: z.number().int().positive().max(100),
    normalizedWeight: z.number().min(0).max(100),
    earnedPoints: z.number().min(0).max(100),
    conflict: z.boolean(),
    finding: z.string().min(1),
    nextAction: z.string().min(1).nullable(),
  })).max(EVIDENCE_COVERAGE_V2_LIMITS.maxParameters),
  failedGates: z.array(z.strictObject({
    id: IdentifierSchema,
    label: z.string().min(1),
    finding: z.string().min(1),
    nextAction: z.string().min(1),
  })).max(EVIDENCE_COVERAGE_V2_LIMITS.maxGateFailures),
  hasConflicts: z.boolean(),
  assessmentDigest: HashSchema,
  reportDigest: HashSchema,
  uncertainty: z.string().min(1),
  authority: z.string().min(1),
});
export type EvidenceCoverageReceipt = z.infer<typeof EvidenceCoverageReceiptSchema>;

export const EvidenceCoverageDeltaSchema = z.strictObject({
  before: z.number().min(0).max(100),
  after: z.number().min(0).max(100),
  delta: z.number().min(-100).max(100),
  resolved: z.array(IdentifierSchema),
  regressed: z.array(IdentifierSchema),
  suppliedReferences: z.array(z.string().min(1)),
});
export type EvidenceCoverageDelta = z.infer<typeof EvidenceCoverageDeltaSchema>;

export function projectEvidenceCoverage(
  report: EvidenceCoverageV2Report,
): EvidenceCoverageReceipt {
  return EvidenceCoverageReceiptSchema.parse({
    method: report.method,
    schemaVersion: report.schemaVersion,
    status: report.status,
    workflow: report.workflow,
    identity: report.identity,
    coverage: report.coverage,
    verdict: report.verdict,
    action: report.action,
    proposedExitCode: report.proposedExitCode,
    parameters: report.parameters.map((parameter) => ({
      id: parameter.id,
      label: parameter.label,
      status: parameter.status,
      baseWeight: parameter.baseWeight,
      normalizedWeight: parameter.normalizedWeight,
      earnedPoints: parameter.earnedPoints,
      conflict: parameter.conflict,
      finding: parameter.finding,
      nextAction: parameter.nextAction,
    })),
    failedGates: report.failedGates.map(({ id, label, finding, nextAction }) => ({
      id,
      label,
      finding,
      nextAction,
    })),
    hasConflicts: report.hasConflicts,
    assessmentDigest: report.assessmentDigest,
    reportDigest: report.reportDigest,
    uncertainty: report.uncertainty,
    authority: report.authority,
  });
}

export function evidenceCoverageStatement(report: EvidenceCoverageReceipt): string {
  const score = report.coverage === null ? "not scored" : `${Math.round(report.coverage * 100) / 100}%`;
  return `Evidence Coverage is ${score} (${report.verdict}).`;
}

export function evidenceCoverageMissing(report: EvidenceCoverageReceipt): string[] {
  return report.parameters
    .filter(({ status }) => status !== "satisfied" && status !== "not-applicable")
    .map(({ label, status, finding, nextAction }) => {
      const prefix = `${label} - ${status.replaceAll("-", " ")}.`;
      const details = `${finding}${nextAction === null ? "" : ` ${nextAction}`}`;
      const available = Math.max(0, 159 - prefix.length - 1);
      return `${prefix} ${details.slice(0, available)}`;
    });
}

export function evidenceCoverageNextActions(report: EvidenceCoverageReceipt): string[] {
  return [...new Set([
    ...report.failedGates.map(({ nextAction }) => nextAction),
    ...report.parameters.flatMap(({ status, nextAction }) =>
      status === "satisfied" || status === "not-applicable" || nextAction === null ? [] : [nextAction]),
  ])];
}
