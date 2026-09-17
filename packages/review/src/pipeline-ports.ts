import type {
  BinaryWorkflowClassification,
  ClassificationInput,
  LegacyScoreInput,
  OptimizationResult,
  ProtectionResult,
  VerificationResult,
  OptimizationInput,
  ProtectionInput,
  VerificationInput,
} from "@context-overflow/core";
import type { SufficiencyReport } from "@context-overflow/core";

export interface CancellationToken {
  readonly signal: AbortSignal;
}

export interface WorkflowClassifierPort {
  classify(input: ClassificationInput, cancellation: CancellationToken): Promise<BinaryWorkflowClassification>;
}

export interface OptimizerPort {
  optimize(input: OptimizationInput, cancellation: CancellationToken): Promise<OptimizationResult>;
}

export interface ProtectorPort {
  protect(input: ProtectionInput, cancellation: CancellationToken): Promise<ProtectionResult>;
}

export interface VerifierPort {
  verify(input: VerificationInput, cancellation: CancellationToken): Promise<VerificationResult>;
}

export interface LegacyScorePort {
  score(input: LegacyScoreInput, cancellation: CancellationToken): Promise<SufficiencyReport>;
}
