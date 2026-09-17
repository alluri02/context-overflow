import assert from "node:assert/strict";
import test from "node:test";
import {
  OptimizationResultSchema,
  PreparedContextSchema,
  ProtectionResultSchema,
  VerificationResultSchema,
  hashText,
  sourceRangeFor,
  type OptimizationResult,
  type VerificationInput,
} from "@context-overflow/core";
import {
  passThroughVerify,
  protectEvidence,
  verifyEvidenceIntegrity,
} from "@context-overflow/review";
import { intakeOf } from "./evidence-helpers.ts";

function cancellation() {
  return { signal: new AbortController().signal };
}

function fixture(): VerificationInput {
  const intake = intakeOf([{ id: "log", content: "ERROR failed\nExpected: one\nReceived: two\n" }], "diagnose");
  const artifact = intake.sources[0]!.artifact;
  const task = { presence: "absent" as const, hash: null };
  const source = { sourceId: artifact.id, hash: artifact.hash };
  const range = sourceRangeFor(artifact.content, 0, artifact.content.length);
  const prepared = PreparedContextSchema.parse({
    schemaVersion: 1,
    method: "reversible-v1",
    caseHandle: `blob:sha256:${"1".repeat(64)}`,
    context: {
      schemaVersion: 1,
      id: "context",
      preparedText: artifact.content,
      evidenceManifest: [],
      retrievalIndex: [],
      transformations: [],
      warnings: [],
      readiness: { status: "ready" },
    },
    mappings: [],
    evidenceCoverage: [],
    tokenChange: { before: intake.sources[0]!.tokenCount, after: intake.sources[0]!.tokenCount, delta: 0 },
  });
  const evaluations = [
    ["CQ-01", "noise"], ["CQ-02", "noise"], ["CQ-04", "noise"], ["CQ-05", "noise"],
    ["CQ-03", "gap"], ["CQ-06", "gap"], ["CQ-07", "conflict"], ["legacy-conflict", "conflict"],
  ] as const;
  const cqEvaluations = evaluations.map(([detectorId, category]) => ({
    detectorId,
    detectorVersion: "detector-v1",
    category,
    outcome: "insufficient-evidence" as const,
    reasonCodes: ["fixture"],
    findingIds: [],
    observedFactReferences: [],
    appliedTransformationIds: [],
  }));
  const classification = {
    schemaVersion: 1 as const,
    classifierVersion: "workflow-rules-v1" as const,
    status: "classified" as const,
    workflow: "unit-test-failure" as const,
    task,
    taskHash: null,
    sourceBindings: [source],
    candidates: ["unit-test-failure" as const],
    reasonCodes: ["fixture"],
    citations: [{ kind: "source" as const, sourceId: artifact.id, range, reasonCode: "fixture" }],
    evidenceContract: {
      schemaVersion: 1 as const,
      workflow: "unit-test-failure" as const,
      requirements: [{
        requirementId: "failure",
        applicability: "always" as const,
        failureScope: "workflow" as const,
        sourceScope: "any-source" as const,
        description: "The captured failure",
      }],
    },
  };
  const optimization: OptimizationResult = OptimizationResultSchema.parse({
    classification,
    evidenceContract: classification.evidenceContract,
    originalAnalysis: {
      schemaVersion: 1,
      analysisVersion: "analysis-v1",
      task,
      sources: [source],
      citations: [{ artifactId: artifact.id, range }],
      failures: [{ failureId: "failure-1", sourceId: artifact.id }],
      observationIds: [],
    },
    noise: {
      originalInputBinding: { task, sources: [source] },
      canonicalPreparationBinding: { caseHandle: prepared.caseHandle, preparedTextHash: hashText(artifact.content) },
      preparedContext: prepared,
      reducedTextHash: hashText(artifact.content),
      cqEvaluations,
      compression: {
        schemaVersion: 1,
        policy: { id: "reversible", version: "v1" },
        sources: [source],
        task,
        tokenizer: { before: intake.sources[0]!.tokenCount, after: intake.sources[0]!.tokenCount },
        tokenChange: { before: intake.sources[0]!.tokenCount, after: intake.sources[0]!.tokenCount, delta: 0 },
        bytes: { before: Buffer.byteLength(artifact.content), after: Buffer.byteLength(artifact.content) },
        operations: [],
        protectedEvidenceIds: [],
        outcome: "unchanged",
        reasons: ["No safe reduction applied"],
      },
    },
    gapEvaluations: [cqEvaluations[4], cqEvaluations[5]],
    gapFindings: [],
    conflictEvaluations: [cqEvaluations[6], cqEvaluations[7]],
    conflictFindings: [],
    orderedStageOutcomes: ["classify", "analyze", "optimize-noise", "optimize-gap", "optimize-conflict"],
  });
  const protection = {
    implementation: "passthrough-v1" as const,
    status: "not-implemented" as const,
    input: optimization,
  };
  return {
    capturedIntake: intake,
    originalAnalysis: optimization.originalAnalysis,
    optimization,
    protection: ProtectionResultSchema.parse(protection),
    currentReview: {
      generation: "00000000-0000-4000-8000-000000000001",
      revision: 1,
      preparation: { caseHandle: prepared.caseHandle, preparedTextHash: hashText(artifact.content) },
    },
    currentPolicy: {
      classifierVersion: "workflow-rules-v1",
      analysisVersion: "analysis-v1",
      reductionPolicy: { id: "reversible", version: "v1" },
      protectionVersion: "passthrough-v1",
      verificationVersion: "passthrough-v1",
    },
  };
}

test("Verify preserves incomplete/conflicting evidence and all payload identities", async () => {
  const input = fixture();
  const before = structuredClone(input);
  const result = await passThroughVerify(input, cancellation());

  assert.deepEqual(result, {
    implementation: "passthrough-v1",
    status: "not-implemented",
    decision: "not-evaluated",
    verificationScore: null,
    input: input.protection,
  });
  assert.strictEqual(result.input, input.protection);
  assert.deepEqual(input, before);
  assert.equal(result.input.input.noise.reducedTextHash, input.optimization.noise.reducedTextHash);
  assert.deepEqual(result.input.input.noise.compression, input.optimization.noise.compression);
  assert.deepEqual(result.input.input.gapFindings, input.optimization.gapFindings);
  assert.deepEqual(result.input.input.conflictFindings, input.optimization.conflictFindings);
});

test("Verify validates input, propagates cancellation, and never converts null to success", async () => {
  const input = fixture();
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(() => passThroughVerify(input, { signal: aborted.signal }), { name: "AbortError" });
  await assert.rejects(() => passThroughVerify({ ...input, currentReview: { ...input.currentReview, revision: 0 } }, cancellation()));
  assert.equal(VerificationResultSchema.safeParse({
    implementation: "passthrough-v1",
    status: "not-implemented",
    decision: "not-evaluated",
    verificationScore: null,
    input: input.protection,
  }).success, true);
  assert.equal(VerificationResultSchema.safeParse({
    implementation: "passthrough-v1",
    status: "verified",
    decision: "passed",
    verificationScore: 1,
    input: input.protection,
  }).success, false);
});

test("a future verifier can inspect complete readonly inputs without internals", () => {
  const input = fixture();
  const seen = [
    input.capturedIntake.sources[0]!.artifact.content,
    input.originalAnalysis.failures,
    input.optimization.noise.compression,
    input.protection.input.conflictFindings,
    input.currentReview.revision,
    input.currentPolicy.verificationVersion,
  ];
  assert.ok(seen.every((value) => value !== undefined));
});

test("real integrity verification binds the exact reduced prompt, sources, and policy", async () => {
  const base = fixture();
  const protection = await protectEvidence(
    { optimization: base.optimization },
    cancellation(),
  );
  const input: VerificationInput = {
    ...base,
    protection,
    currentPolicy: {
      ...base.currentPolicy,
      protectionVersion: "evidence-protection-v1",
      verificationVersion: "evidence-integrity-v1",
    },
  };
  const passed = await verifyEvidenceIntegrity(input, cancellation());
  assert.equal(passed.implementation, "evidence-integrity-v1");
  assert.equal(passed.decision, "passed");
  assert.equal(passed.verificationScore, 1);
  if (passed.implementation !== "evidence-integrity-v1") {
    throw new Error("Expected real verification.");
  }
  assert.deepEqual(passed.failures, []);
  assert.equal(passed.measurements.protectedEvidenceRecall, 1);
  assert.equal(passed.measurements.protectedEvidenceExactness, 1);
  assert.equal(passed.measurements.sourceProvenanceRetention, 1);

  const wrongReview = await verifyEvidenceIntegrity({
    ...input,
    currentReview: {
      ...input.currentReview,
      preparation: {
        ...input.currentReview.preparation,
        preparedTextHash: `sha256:${"9".repeat(64)}`,
      },
    },
  }, cancellation());
  assert.equal(wrongReview.implementation, "evidence-integrity-v1");
  assert.equal(wrongReview.decision, "failed");
  assert.equal(wrongReview.verificationScore, 0);
  if (wrongReview.implementation !== "evidence-integrity-v1") {
    throw new Error("Expected real verification.");
  }
  assert.ok(wrongReview.failures.some((failure) => /current review/.test(failure)));
});
