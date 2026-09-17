import assert from "node:assert/strict";
import test from "node:test";
import {
  BinaryWorkflowClassificationSchema,
  IntakeOutputSchema,
  createPipelineClassificationEnvelope,
  hashText,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";
import {
  canonicalEvaluations,
  optimizePipeline,
  prepareNoise,
  type OptimizationCompositionInput,
  type OptimizationStageAdapters,
} from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore } from "./reduction-helpers.ts";

function fixture(content = "FAIL first\nError: first\n"): OptimizationCompositionInput {
  const base = intakeOf([{ id: "log", content }], "diagnose");
  const intake = IntakeOutputSchema.parse({ ...base, request: "Diagnose the failed CI build." });
  const artifact = intake.sources[0]!.artifact;
  const envelope = createPipelineClassificationEnvelope(BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v2",
    label: "ci_failure",
    confidence: 0.9,
    decisionType: "score",
    ciScore: 10,
    bugFixScore: 0,
    matchedFeatures: [],
    ambiguous: false,
    reason: "Fixture",
    inputBinding: {
      taskHash: hashText(intake.request!),
      sourceBindings: [{ id: artifact.id, hash: artifact.hash }],
    },
  }));
  const classification = {
    schemaVersion: 1 as const,
    classifierVersion: "workflow-rules-v1" as const,
    status: "classified" as const,
    workflow: "ci-failure" as const,
    task: { presence: "present" as const, hash: hashText(intake.request!) },
    taskHash: hashText(intake.request!),
    sourceBindings: [{ sourceId: artifact.id, hash: artifact.hash }],
    candidates: ["ci-failure" as const],
    reasonCodes: ["fixture"],
    citations: [{ kind: "task" as const, sourceId: null, range: null, reasonCode: "fixture" }],
    evidenceContract: {
      schemaVersion: 1 as const,
      workflow: "ci-failure" as const,
      requirements: [{
        requirementId: "failure",
        applicability: "always" as const,
        failureScope: "workflow" as const,
        sourceScope: "any-source" as const,
        description: "The captured failure",
      }],
    },
  };
  const originalAnalysis = analyzeOriginalSources({ intake, classification: envelope });
  return {
    intake,
    classification,
    evidenceContract: classification.evidenceContract,
    originalAnalysis,
    store: new MemoryStore(),
    classificationEnvelope: envelope,
  };
}

function instrument(
  input: OptimizationCompositionInput,
  events: string[],
): Partial<OptimizationStageAdapters> {
  return {
    noise: async (value) => {
      events.push(`noise:${value.originalAnalysis === input.originalAnalysis}`);
      assert.equal(value.classificationEnvelope, input.classificationEnvelope);
      return prepareNoise(value);
    },
    gap: async (value) => {
      events.push(`gap:${value.originalAnalysis === input.originalAnalysis}:${value.noise.reducedTextHash}`);
      assert.equal(value.classificationEnvelope, input.classificationEnvelope);
      return {
        noise: value.noise,
        observations: [],
        gapEvaluations: [
          {
            detectorId: "CQ-03",
            detectorVersion: "test",
            category: "gap",
            outcome: "not-detected",
            reasonCodes: ["complete"],
            findingIds: [],
            observedFactReferences: [],
            appliedTransformationIds: [],
          },
          {
            detectorId: "CQ-06",
            detectorVersion: "test",
            category: "gap",
            outcome: "not-detected",
            reasonCodes: ["present"],
            findingIds: [],
            observedFactReferences: [],
            appliedTransformationIds: [],
          },
        ],
        gapFindings: [],
      };
    },
    conflict: async (value) => {
      events.push(`conflict:${value.originalAnalysis === input.originalAnalysis}:${value.noise.reducedTextHash}`);
      assert.equal(value.classificationEnvelope, input.classificationEnvelope);
      return {
        noise: value.noise,
        observations: [],
        conflictEvaluations: [{
          detectorId: "CQ-07",
          detectorVersion: "test",
          category: "conflict",
          outcome: "not-detected",
          reasonCodes: ["not-compared"],
          findingIds: [],
          observedFactReferences: [],
          appliedTransformationIds: [],
        }],
        conflictFindings: [],
      };
    },
    legacyConflict: async (value) => {
      events.push(`legacy:${value.originalAnalysis === input.originalAnalysis}:${value.noise.reducedTextHash}`);
      assert.equal(value.classificationEnvelope, input.classificationEnvelope);
      return {
        noise: value.noise,
        declarations: [],
        conflictEvaluations: [{
          detectorId: "legacy-conflict",
          detectorVersion: "test",
          category: "conflict",
          outcome: "not-detected",
          reasonCodes: ["none"],
          findingIds: [],
          observedFactReferences: [],
          appliedTransformationIds: [],
        }],
        conflictFindings: [],
      };
    },
  };
}

test("composes injected stages in canonical order with one shared OriginalAnalysis and binary binding", async () => {
  const input = fixture();
  const events: string[] = [];
  const result = await optimizePipeline(input, { stages: instrument(input, events) });
  assert.deepEqual(events.map((event) => event.split(":")[0]), ["noise", "gap", "conflict", "legacy"]);
  assert.ok(events.every((event) => event.includes("true")));
  assert.deepEqual(result.orderedStageOutcomes, [
    "classify", "analyze", "optimize-noise", "optimize-gap", "optimize-conflict",
  ]);
  assert.deepEqual(result.classificationEnvelope, input.classificationEnvelope);
  assert.deepEqual(result.classificationEnvelope?.binary, input.classificationEnvelope?.binary);
  assert.deepEqual(result.classificationEnvelope?.routing, input.classificationEnvelope?.routing);
  assert.deepEqual(canonicalEvaluations(result).map(({ detectorId }) => detectorId), [
    "CQ-01", "CQ-02", "CQ-04", "CQ-05", "CQ-03", "CQ-06", "CQ-07", "legacy-conflict",
  ]);
});

test("preserves Noise identity through Gap and Conflict while retaining both conflict detectors", async () => {
  const input = fixture("Tests 2 failed\nFAIL first\nFAIL second\nOutput truncated\n");
  const result = await optimizePipeline(input);
  assert.equal(result.conflictEvaluations[0]?.detectorId, "CQ-07");
  assert.equal(result.conflictEvaluations[1]?.detectorId, "legacy-conflict");
  assert.equal(result.noise.reducedTextHash, result.noise.canonicalPreparationBinding.preparedTextHash);
  assert.equal(result.gapEvaluations.length, 2);
  assert.equal(result.conflictEvaluations.length, 2);
});

test("cancellation between stages and malformed stage results propagate explicitly", async () => {
  const input = fixture();
  const controller = new AbortController();
  await assert.rejects(
    optimizePipeline(input, {
      signal: controller.signal,
      stages: {
        noise: async (value) => {
          const result = await prepareNoise(value);
          controller.abort();
          return result;
        },
      },
    }),
    (error: Error) => error.name === "AbortError",
  );
  await assert.rejects(
    optimizePipeline(input, {
      stages: {
        gap: async () => ({ noise: {} } as never),
      },
    }),
    /Gap stage returned a malformed (result|Noise)/,
  );
});

test("rejects binary envelopes bound to different originals without classifier or host calls", async () => {
  const input = fixture();
  const other = fixture("FAIL other\nError: other\n");
  await assert.rejects(
    optimizePipeline({ ...input, classificationEnvelope: other.classificationEnvelope! }),
    /Binary classification envelope is not bound/,
  );
});
