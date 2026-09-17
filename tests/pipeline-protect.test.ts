import assert from "node:assert/strict";
import test from "node:test";
import {
  hashText,
  countTokens,
  sourceRangeFor,
  utf8EstimateTokenizer,
  PreparedContextSchema,
  type OptimizationResult,
} from "@context-overflow/core";
import { passThroughProtect } from "@context-overflow/review";

const text = "FAIL app.test.ts:12\n";
const source = {
  sourceId: "test-log",
  hash: hashText(text),
};
const task = {
  presence: "present" as const,
  hash: hashText("Fix the failing test"),
};
const reference = {
  artifactId: "test-log",
  range: sourceRangeFor(text, 0, text.length),
};
const tokenCount = countTokens(text, utf8EstimateTokenizer);
const preparedContext = PreparedContextSchema.parse({
  schemaVersion: 1 as const,
  method: "reversible-v1" as const,
  caseHandle: `blob:${hashText("case")}`,
  context: {
    schemaVersion: 1 as const,
    id: "context",
    preparedText: text,
    evidenceManifest: [],
    retrievalIndex: [],
    transformations: [],
    warnings: [],
    readiness: { status: "ready" as const },
  },
  mappings: [],
  evidenceCoverage: [],
  tokenChange: { before: tokenCount, after: tokenCount, delta: 0 },
});
const evaluation = (detectorId: "CQ-01" | "CQ-02" | "CQ-03" | "CQ-04" | "CQ-05" | "CQ-06" | "CQ-07" | "legacy-conflict", category: "noise" | "gap" | "conflict") => ({
  detectorId,
  detectorVersion: "detector-v1",
  category,
  outcome: "not-detected" as const,
  reasonCodes: ["not-found"],
  findingIds: [],
  observedFactReferences: [],
  appliedTransformationIds: [],
});

function makeOptimization(): OptimizationResult {
  const noiseEvaluations = [
    evaluation("CQ-01", "noise"),
    evaluation("CQ-02", "noise"),
    evaluation("CQ-04", "noise"),
    evaluation("CQ-05", "noise"),
  ];
  const gapEvaluations = [evaluation("CQ-03", "gap"), evaluation("CQ-06", "gap")];
  const conflictEvaluations = [evaluation("CQ-07", "conflict"), evaluation("legacy-conflict", "conflict")];
  return {
    classification: {
      schemaVersion: 1,
      classifierVersion: "workflow-rules-v1",
      status: "classified",
      workflow: "unit-test-failure",
      task,
      taskHash: task.hash,
      sourceBindings: [source],
      candidates: ["unit-test-failure"],
      reasonCodes: ["test-failure"],
      citations: [{ kind: "task", sourceId: null, range: null, reasonCode: "test-failure" }],
      evidenceContract: {
        schemaVersion: 1,
        workflow: "unit-test-failure",
        requirements: [{
          requirementId: "failing-test",
          applicability: "always",
          failureScope: "failure",
          sourceScope: "named-source",
          description: "The failing test identity",
        }],
      },
    },
    evidenceContract: {
      schemaVersion: 1,
      workflow: "unit-test-failure",
      requirements: [{
        requirementId: "failing-test",
        applicability: "always",
        failureScope: "failure",
        sourceScope: "named-source",
        description: "The failing test identity",
      }],
    },
    originalAnalysis: {
      schemaVersion: 1,
      analysisVersion: "analysis-v1",
      task,
      sources: [source],
      citations: [reference],
      failures: [{ failureId: "failure:test:1", sourceId: "test-log" }],
      observationIds: ["observation-gap", "observation-conflict"],
    },
    noise: {
      originalInputBinding: { task, sources: [source] },
      canonicalPreparationBinding: {
        caseHandle: preparedContext.caseHandle,
        preparedTextHash: hashText(text),
      },
      preparedContext,
      reducedTextHash: hashText(text),
      cqEvaluations: [
        ...noiseEvaluations,
        evaluation("CQ-03", "gap"),
        evaluation("CQ-06", "gap"),
        evaluation("CQ-07", "conflict"),
        evaluation("legacy-conflict", "conflict"),
      ],
      compression: {
        schemaVersion: 1,
        policy: { id: "reversible", version: "v1" },
        sources: [source],
        task,
        tokenizer: { before: tokenCount, after: tokenCount },
        tokenChange: { before: tokenCount, after: tokenCount, delta: 0 },
        bytes: { before: Buffer.byteLength(text), after: Buffer.byteLength(text) },
        operations: [],
        protectedEvidenceIds: [],
        outcome: "unchanged",
        reasons: ["No safe reduction applied"],
      },
    },
    gapEvaluations,
    gapFindings: [{
      findingId: "gap-missing-assertion",
      detectorId: "CQ-06",
      category: "gap",
      authority: "deterministic",
      requirementId: "failing-test",
      factKind: null,
      failure: { failureId: "failure:test:1", sourceId: "test-log" },
      citations: [reference],
      evidenceCoverage: "absent",
      suggestedNextEvidence: ["Capture the failing assertion values"],
    }],
    conflictEvaluations,
    conflictFindings: [{
      findingId: "conflict-freshness",
      detectorId: "CQ-07",
      category: "conflict",
      authority: "deterministic",
      requirementId: null,
      factKind: "freshness",
      failure: null,
      citations: [reference],
      evidenceCoverage: "unknown",
      suggestedNextEvidence: [],
    }],
    orderedStageOutcomes: [
      "classify",
      "analyze",
      "optimize-noise",
      "optimize-gap",
      "optimize-conflict",
    ],
  };
}

const activeCancellation = { signal: new AbortController().signal };

test("Protect returns the complete optimization result without rewriting identity", async () => {
  const optimization = makeOptimization();
  const before = JSON.stringify(optimization);
  const beforeHash = hashText(before);

  const result = await passThroughProtect({ optimization }, activeCancellation);

  assert.equal(result.implementation, "passthrough-v1");
  assert.equal(result.status, "not-implemented");
  assert.strictEqual(result.input, optimization);
  assert.strictEqual(result.input.noise.preparedContext, optimization.noise.preparedContext);
  assert.equal(hashText(JSON.stringify(result.input)), beforeHash);
  assert.deepEqual(result.input, JSON.parse(before));
  assert.equal(JSON.stringify(result).includes('"protected"'), false);
  assert.equal(JSON.stringify(result).includes('"passed"'), false);
  assert.equal(JSON.stringify(result).includes('"score"'), false);
  assert.deepEqual(result.input.gapFindings, optimization.gapFindings);
  assert.deepEqual(result.input.conflictFindings, optimization.conflictFindings);
});

test("Protect propagates cancellation before validating or returning", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));

  await assert.rejects(
    passThroughProtect({ optimization: makeOptimization() }, { signal: controller.signal }),
    (error: unknown) => error === controller.signal.reason,
  );
});

test("Protect propagates explicit optimization contract errors", async () => {
  const optimization = makeOptimization();
  const invalid = { ...optimization, noise: { ...optimization.noise, reducedTextHash: hashText("different") } };

  await assert.rejects(
    passThroughProtect({ optimization: invalid }, activeCancellation),
    (error: { name?: string }) => error.name === "ZodError",
  );
});
