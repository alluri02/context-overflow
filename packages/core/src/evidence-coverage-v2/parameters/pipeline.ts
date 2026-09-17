import type { IntakeOutput } from "../../intake.js";
import type {
  CqEvaluation,
  OptimizationResult,
} from "../../pipeline-contracts.js";
import type { PipelineClassificationEnvelope } from "../../workflow-contracts.js";
import type {
  EvidenceCoverageV2Provenance,
} from "../contracts.js";

export interface EvidenceCoverageV2PipelineParameterContext {
  readonly intake: IntakeOutput;
  readonly envelope: PipelineClassificationEnvelope;
  readonly optimization: OptimizationResult;
  readonly provenance: readonly EvidenceCoverageV2Provenance[];
  readonly runRevision: Extract<EvidenceCoverageV2Provenance, { kind: "run-revision" }> | undefined;
  readonly sourceResolution:
    Extract<EvidenceCoverageV2Provenance, { kind: "authorized-source-resolution" }> | undefined;
  evidenceIds(categories?: readonly string[]): string[];
  evidenceDescriptions(categories: readonly string[]): string[];
  provenanceIdsForEvidence(ids: readonly string[]): string[];
  evaluation(detectorId: "CQ-03" | "CQ-06" | "CQ-07" | "legacy-conflict"): CqEvaluation | undefined;
}
