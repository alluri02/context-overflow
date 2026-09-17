import {
  createSourceIndex,
  hashText,
  IntakeOutputSchema,
  OptimizationResultSchema,
  OriginalAnalysisSchema,
  PipelinePolicyIdentitySchema,
  ProtectionResultSchema,
  VerificationResultSchema,
  type VerificationInput,
  type VerificationResult,
} from "@context-overflow/core";
import { z } from "zod";
import type { CancellationToken } from "../pipeline-ports.js";

export type VerifyStageResult = VerificationResult;

const CurrentReviewSchema = z.strictObject({
  generation: z.uuid(),
  revision: z.number().int().positive(),
  preparation: z.strictObject({
    caseHandle: z.string().regex(/^blob:sha256:[0-9a-f]{64}$/),
    preparedTextHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  }),
});

const VerificationInputSchema = z.strictObject({
  capturedIntake: IntakeOutputSchema,
  originalAnalysis: OriginalAnalysisSchema,
  optimization: OptimizationResultSchema,
  protection: ProtectionResultSchema,
  currentReview: CurrentReviewSchema,
  currentPolicy: PipelinePolicyIdentitySchema,
});

export async function passThroughVerify(
  input: VerificationInput,
  cancellation: CancellationToken,
): Promise<VerifyStageResult> {
  cancellation.signal.throwIfAborted();
  VerificationInputSchema.parse(input);
  cancellation.signal.throwIfAborted();

  if (input.protection.implementation !== "passthrough-v1") {
    throw new TypeError("Passthrough verification requires passthrough protection.");
  }
  const result: VerificationResult = {
    implementation: "passthrough-v1" as const,
    status: "not-implemented" as const,
    decision: "not-evaluated" as const,
    verificationScore: null,
    input: input.protection,
  };
  return result;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 1 : numerator / denominator;
}

export async function verifyEvidenceIntegrity(
  input: VerificationInput,
  cancellation: CancellationToken,
): Promise<VerifyStageResult> {
  cancellation.signal.throwIfAborted();
  const parsed = VerificationInputSchema.parse(input);
  if (parsed.protection.implementation !== "evidence-protection-v1") {
    throw new TypeError("Evidence integrity verification requires the real evidence-protection stage.");
  }
  const failures: string[] = [];
  const optimization = parsed.optimization;
  const document = optimization.noise.preparedContext;
  const required = parsed.protection.requiredEvidenceIds;
  const manifest = new Map(document.context.evidenceManifest.map((span) => [span.id, span]));
  const coverage = new Map(document.evidenceCoverage.map((entry) => [entry.evidenceId, entry]));
  const sources = new Map(parsed.capturedIntake.sources.map(({ artifact }) => [artifact.id, artifact]));
  const output = createSourceIndex(document.context.preparedText);

  if (hashText(document.context.preparedText)
    !== optimization.noise.canonicalPreparationBinding.preparedTextHash
    || optimization.noise.reducedTextHash
      !== optimization.noise.canonicalPreparationBinding.preparedTextHash) {
    failures.push("The reduced prompt hash does not match the canonical preparation binding.");
  }
  if (parsed.currentReview.preparation.caseHandle
    !== optimization.noise.canonicalPreparationBinding.caseHandle
    || parsed.currentReview.preparation.preparedTextHash
      !== optimization.noise.canonicalPreparationBinding.preparedTextHash) {
    failures.push("The current review does not identify the optimized preparation and reduced prompt.");
  }
  if (parsed.currentPolicy.protectionVersion !== "evidence-protection-v1"
    || parsed.currentPolicy.verificationVersion !== "evidence-integrity-v1") {
    failures.push("The current pipeline policy does not require real evidence protection and verification.");
  }
  const expectedSources = parsed.capturedIntake.sources
    .map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash }));
  if (JSON.stringify(expectedSources) !== JSON.stringify(optimization.originalAnalysis.sources)
    || JSON.stringify(expectedSources)
      !== JSON.stringify(optimization.noise.originalInputBinding.sources)
    || JSON.stringify(expectedSources) !== JSON.stringify(optimization.noise.compression.sources)) {
    failures.push("Original source identities do not agree across intake, analysis, and optimization.");
  }

  let preserved = 0;
  let exact = 0;
  let provenance = 0;
  for (const evidenceId of required) {
    cancellation.signal.throwIfAborted();
    const span = manifest.get(evidenceId);
    const entry = coverage.get(evidenceId);
    if (span === undefined || entry === undefined) {
      failures.push(`Protected evidence "${evidenceId}" is missing from the prepared package.`);
      continue;
    }
    preserved += 1;
    const source = sources.get(span.artifactId);
    if (source === undefined) {
      failures.push(`Protected evidence "${evidenceId}" references an unknown original source.`);
      continue;
    }
    let sourceContent = "";
    try {
      sourceContent = createSourceIndex(source.content).slice(span.range);
    } catch {
      failures.push(`Protected evidence "${evidenceId}" has invalid original-source coordinates.`);
      continue;
    }
    if (sourceContent !== span.content || hashText(sourceContent) !== span.hash) {
      failures.push(`Protected evidence "${evidenceId}" no longer matches its exact original bytes.`);
      continue;
    }
    exact += 1;
    if (entry.storage.handle !== `blob:${source.hash}`
      || JSON.stringify(entry.storage.range) !== JSON.stringify(span.range)) {
      failures.push(`Protected evidence "${evidenceId}" lost its exact source provenance.`);
      continue;
    }
    if (entry.outputRange !== null) {
      let visible = "";
      try {
        visible = output.slice(entry.outputRange);
      } catch {
        failures.push(`Protected evidence "${evidenceId}" has invalid reduced-prompt coordinates.`);
        continue;
      }
      if (visible !== span.content) {
        failures.push(`Visible protected evidence "${evidenceId}" changed in the reduced prompt.`);
        continue;
      }
    }
    provenance += 1;
  }

  const measurements = {
    requiredEvidence: required.length,
    preservedEvidence: preserved,
    exactEvidence: exact,
    provenanceEvidence: provenance,
    protectedEvidenceRecall: ratio(preserved, required.length),
    protectedEvidenceExactness: ratio(exact, required.length),
    sourceProvenanceRetention: ratio(provenance, required.length),
  };
  const result = VerificationResultSchema.parse({
    implementation: "evidence-integrity-v1",
    status: "verified",
    decision: failures.length === 0 ? "passed" : "failed",
    verificationScore: failures.length === 0 ? 1 : 0,
    failures,
    measurements,
    input: parsed.protection,
  });
  cancellation.signal.throwIfAborted();
  return result;
}
