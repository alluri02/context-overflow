import { PipelineReviewBindingSchema } from "@context-overflow/review";
import type {
  EvidenceCoverageReceipt, EvidenceCoverageRecord, ValidatedReview,
} from "@context-overflow/review";
import type { ContextAssessment } from "@context-overflow/core";
import {
  AuditContextAssessmentSchema, AuditError, AuditEvidenceCoverageGateFactSchema,
  AuditEvidenceCoverageSchema, PreparationSnapshotSchema,
} from "./contracts.js";
import type {
  AuditEvidenceCoverage, AuditEvidenceCoverageGateFact, PreparationSnapshot,
} from "./contracts.js";

export interface CreatePreparationSnapshotInput {
  review: ValidatedReview;
  preparationId: string;
  revision: number;
  previousPreparationId: string | null;
  trigger: "initial" | "evidence-added" | "omission-restored" | "reprepared";
}

function boundedDetail(value: string): { value: string; truncated: boolean } {
  let result = "";
  for (const character of value) {
    if (result.length + character.length > 256) return { value: result, truncated: true };
    result += character;
  }
  return { value: result, truncated: false };
}

export function projectContextAssessment(assessment: ContextAssessment) {
  const reason = boundedDetail(assessment.reason);
  return AuditContextAssessmentSchema.parse({
    schemaVersion: assessment.schemaVersion,
    classification: assessment.classification,
    intentConfidence: assessment.intentConfidence,
    reason: reason.value,
    reasonTruncated: reason.truncated,
    tokens: assessment.tokens,
    signals: assessment.signals.map((signal) => ({
      id: signal.id,
      outcome: signal.outcome ?? (signal.hit ? "detected" : "not-evaluated"),
      hit: signal.hit,
    })),
    missingOrIncompleteEvidence: assessment.missingOrIncompleteEvidence.map((finding) => {
      const description = boundedDetail(finding.description);
      const suggestions = finding.suggestedNextEvidence.slice(0, 2).map(boundedDetail);
      return {
        findingId: finding.findingId,
        detectorId: finding.detectorId,
        requirement: finding.requirement,
        status: finding.status,
        description: description.value,
        suggestedNextEvidence: suggestions.map((suggestion) => suggestion.value),
        detailsTruncated: description.truncated
          || finding.suggestedNextEvidence.length > suggestions.length
          || suggestions.some((suggestion) => suggestion.truncated),
      };
    }),
  });
}

export function projectEvidenceCoverage(record: EvidenceCoverageRecord): AuditEvidenceCoverage {
  const report = record.body.result;
  return AuditEvidenceCoverageSchema.parse({
    method: report.method,
    schemaVersion: report.schemaVersion,
    status: report.status,
    workflow: report.workflow,
    integrity: report.integrity.status,
    coverage: report.coverage,
    verdict: report.verdict,
    action: report.action,
    proposedExitCode: report.proposedExitCode,
    hasConflicts: report.hasConflicts,
    thresholds: report.thresholds,
    evidenceSet: {
      totalOccurrenceCount: report.evidenceSet.totalOccurrenceCount,
      evaluatedOccurrenceCount: report.evidenceSet.evaluatedOccurrenceCount,
      truncated: report.evidenceSet.truncated,
    },
    parameters: report.parameters.map((parameter) => ({
      id: parameter.id,
      status: parameter.status,
      baseWeight: parameter.baseWeight,
      normalizedWeight: parameter.normalizedWeight,
      earnedPoints: parameter.earnedPoints,
      conflict: parameter.conflict,
    })),
    failedGateIds: report.failedGates.map(({ id }) => id),
    gate: {
      requestedAction: record.body.gate.requestedAction,
      decision: record.body.gate.decision,
      enforcement: record.body.gate.enforcement,
      exitCode: record.body.gate.exitCode,
    },
    assessmentDigest: report.assessmentDigest,
    reportDigest: report.reportDigest,
  });
}

export function projectEvidenceCoverageGateFact(
  receipt: EvidenceCoverageReceipt,
): AuditEvidenceCoverageGateFact {
  return AuditEvidenceCoverageGateFactSchema.parse({
    workflow: receipt.workflow,
    coverage: receipt.coverage,
    verdict: receipt.verdict,
    action: receipt.action,
    reportDigest: receipt.reportDigest,
  });
}

export function createPreparationSnapshot(input: CreatePreparationSnapshotInput): PreparationSnapshot {
  const binding = PipelineReviewBindingSchema.safeParse(input.review.binding);
  const assessment = input.review.pipeline;
  const contextAssessment = assessment?.body.contextAssessment;
  if (!binding.success || assessment === undefined || contextAssessment === undefined) {
    throw new AuditError("invalid-audit", "Telemetry requires a validated pipeline review with ContextAssessment v1.");
  }
  const classification = binding.data.pipeline.classification;
  if (binding.data.pipeline.assessment.digest !== assessment.digest
    || binding.data.pipeline.projection.digest !== assessment.body.projection.textHash
    || binding.data.caseHandle !== assessment.body.preparation.caseHandle
    || !("label" in classification)
    || classification.label !== contextAssessment.classification) {
    throw new AuditError("invalid-audit", "The pipeline review identity does not match its context assessment.");
  }
  const coverageIdentity = binding.data.pipeline.evidenceCoverage;
  const coverageRecord = input.review.evidenceCoverage;
  if ((coverageIdentity === undefined) !== (coverageRecord === undefined)) {
    throw new AuditError("invalid-audit", "A bound Evidence Coverage identity requires its exact sidecar, and vice versa.");
  }
  if (coverageIdentity !== undefined && coverageRecord !== undefined
    && (coverageRecord.digest !== coverageIdentity.digest
      || coverageRecord.body.result.reportDigest !== coverageIdentity.reportDigest
      || coverageRecord.body.deliveryDigest !== coverageIdentity.deliveryDigest
      || coverageRecord.body.assessmentDigest !== assessment.digest
      || coverageRecord.body.caseHandle !== binding.data.caseHandle
      || coverageRecord.body.preparedTextHash !== binding.data.payloadDigest)) {
    throw new AuditError("invalid-audit", "The Evidence Coverage sidecar does not match the reviewed pipeline identity.");
  }
  return PreparationSnapshotSchema.parse({
    preparationId: input.preparationId,
    revision: input.revision,
    previousPreparationId: input.previousPreparationId,
    trigger: input.trigger,
    caseHandle: binding.data.caseHandle,
    sourceCount: assessment.body.sources.length,
    contextAssessment: projectContextAssessment(contextAssessment),
    evidenceCoverage: coverageRecord === undefined ? null : projectEvidenceCoverage(coverageRecord),
    pipeline: {
      assessmentDigest: assessment.digest,
      projectionDigest: assessment.body.projection.textHash,
      projectionKind: assessment.body.projection.kind,
      classifierVersion: assessment.body.policy.classifierVersion,
      analysisVersion: assessment.body.policy.analysisVersion,
      reductionPolicyVersion: assessment.body.policy.reductionPolicy.version,
    },
  });
}
