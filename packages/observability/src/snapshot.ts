import { PipelineReviewBindingSchema } from "@context-overflow/review";
import type { ValidatedReview } from "@context-overflow/review";
import type { ContextAssessment } from "@context-overflow/core";
import { AuditContextAssessmentSchema, AuditError, PreparationSnapshotSchema } from "./contracts.js";
import type { PreparationSnapshot } from "./contracts.js";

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
  return PreparationSnapshotSchema.parse({
    preparationId: input.preparationId,
    revision: input.revision,
    previousPreparationId: input.previousPreparationId,
    trigger: input.trigger,
    caseHandle: binding.data.caseHandle,
    sourceCount: assessment.body.sources.length,
    contextAssessment: projectContextAssessment(contextAssessment),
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
