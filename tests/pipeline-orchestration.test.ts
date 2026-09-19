import assert from "node:assert/strict";
import test from "node:test";
import {
  BinaryWorkflowClassificationSchema,
  CqEvaluationSchema,
  FindingSchema,
  IntakeOutputSchema,
  OptimizationResultSchema,
  ProtectionResultSchema,
  VerificationResultSchema,
  createPipelineClassificationEnvelope,
  hashText,
  type ClassificationInput,
  type OriginalAnalysis,
  type OptimizationInput,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";
import {
  prepareNoise,
  type NoiseInput,
} from "@context-overflow/reducer";
import {
  runContextPipeline,
  scoreWithLegacySufficiency,
  type ContextPipelineDependencies,
  type ContextPipelineInput,
} from "@context-overflow/review";
import type { CancellationToken } from "@context-overflow/review";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore } from "./reduction-helpers.ts";

interface Fixture {
  input: ContextPipelineInput;
  classificationInput: ClassificationInput;
  binary: ReturnType<typeof BinaryWorkflowClassificationSchema.parse>;
}

function fixture(): Fixture {
  const task = "Diagnose the failed CI build.";
  const base = intakeOf([{ id: "log", content: "Tests 1 failed\nFAIL app.test.ts\nError: expected one\n" }], "diagnose");
  const intake = IntakeOutputSchema.parse({ ...base, request: task });
  const artifact = intake.sources[0]!.artifact;
  const binary = BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v2",
    label: "ci_failure",
    confidence: 0.9,
    decisionType: "score",
    ciScore: 10,
    bugFixScore: 0,
    matchedFeatures: [{
      id: "ci-request",
      source: "task",
      contribution: 10,
      citation: { kind: "task", sourceId: null, range: null },
    }],
    ambiguous: false,
    reason: "Fixture classification.",
    inputBinding: {
      taskHash: hashText(task),
      sourceBindings: [{ id: artifact.id, hash: artifact.hash }],
    },
  });
  const classificationInput: ClassificationInput = {
    intake,
    task,
    sourceTypes: { [artifact.id]: artifact.type },
  };
  const preparation = {
    caseHandle: `blob:sha256:${"1".repeat(64)}`,
    preparedTextHash: hashText(artifact.content),
  };
  const currentReview = {
    generation: "00000000-0000-4000-8000-000000000001",
    revision: 1,
    preparation,
  };
  const input: ContextPipelineInput = {
    classificationInput,
    currentReview,
    currentPolicy: {
      classifierVersion: "binary-workflow-rules-v2",
      analysisVersion: "analysis-v1",
      reductionPolicy: { id: "reversible", version: "v1" },
      protectionVersion: "passthrough-v1",
      verificationVersion: "passthrough-v1",
    },
    projection: {
      kind: "manual",
      policyVersion: "projection-v1",
      textHash: hashText(artifact.content),
      text: artifact.content,
    },
    baseReviewBinding: currentReview,
  };
  return { input, classificationInput, binary };
}

function evaluation(
  detectorId: "CQ-03" | "CQ-06" | "CQ-07" | "legacy-conflict",
  category: "gap" | "conflict",
) {
  return CqEvaluationSchema.parse({
    detectorId,
    detectorVersion: "test-v1",
    category,
    outcome: "detected",
    reasonCodes: ["fixture-finding"],
    findingIds: [`${detectorId}-finding`],
    observedFactReferences: [],
    appliedTransformationIds: [],
  });
}

function dependencies(
  fixtureValue: Fixture,
  events: string[],
  options: { abortAfter?: string; rejectAt?: string; includeFindings?: boolean } = {},
  abortController = new AbortController(),
): ContextPipelineDependencies {
  const store = new MemoryStore();
  const envelope = createPipelineClassificationEnvelope(fixtureValue.binary);
  const tokenForStage = (token: CancellationToken, phase: string): void => {
    events.push(phase);
    if (options.abortAfter === phase && !token.signal.aborted) {
      abortController.abort();
    }
  };
  const reject = (phase: string): void => {
    if (options.rejectAt === phase) {
      throw new Error(`${phase} rejected`);
    }
  };
  const analyzer = {
    async analyze(value: Parameters<typeof analyzeOriginalSources>[0], token: CancellationToken): Promise<OriginalAnalysis> {
      tokenForStage(token, "analyze");
      reject("analyze");
      return analyzeOriginalSources(value);
    },
  };
  return {
    classifier: {
      async classify(value, token) {
        tokenForStage(token, "classify");
        reject("classify");
        assert.deepEqual(value, fixtureValue.classificationInput);
        return fixtureValue.binary;
      },
    },
    analyzer,
    optimizer: {
      async optimize(value: OptimizationInput, token) {
        tokenForStage(token, "optimize");
        reject("optimize");
        assert.deepEqual(value.classificationEnvelope, envelope);
        assert.deepEqual(value.originalAnalysis.sources, [{
          sourceId: "log",
          hash: fixtureValue.input.classificationInput.intake.sources[0]!.artifact.hash,
        }]);
        const noise = await prepareNoise({
          ...value,
          classificationEnvelope: envelope,
          store,
        } satisfies NoiseInput);
        const citations = value.originalAnalysis.citations.slice(0, 1);
        const gapFindings = options.includeFindings && citations.length > 0
          ? [FindingSchema.parse({
              findingId: "CQ-03-finding",
              detectorId: "CQ-03",
              category: "gap",
              authority: "deterministic",
              requirementId: null,
              factKind: "original-capture",
              failure: null,
              citations,
              evidenceCoverage: "partial",
              suggestedNextEvidence: ["Capture the complete original run output."],
            })]
          : [];
        const conflictFindings = options.includeFindings && citations.length > 0
          ? [FindingSchema.parse({
              findingId: "CQ-07-finding",
              detectorId: "CQ-07",
              category: "conflict",
              authority: "deterministic",
              requirementId: null,
              factKind: "source-freshness-comparison",
              failure: null,
              citations,
              evidenceCoverage: "unknown",
              suggestedNextEvidence: ["Provide an authorized source comparison."],
            })]
          : [];
        return OptimizationResultSchema.parse({
          classification: value.classification,
          evidenceContract: value.evidenceContract,
          classificationEnvelope: envelope,
          originalAnalysis: value.originalAnalysis,
          noise,
          gapEvaluations: [
            evaluation("CQ-03", "gap"),
            evaluation("CQ-06", "gap"),
          ],
          gapFindings,
          conflictEvaluations: [
            evaluation("CQ-07", "conflict"),
            evaluation("legacy-conflict", "conflict"),
          ],
          conflictFindings,
          orderedStageOutcomes: [
            "classify",
            "analyze",
            "optimize-noise",
            "optimize-gap",
            "optimize-conflict",
          ],
        });
      },
    },
    protector: {
      async protect(value, token) {
        tokenForStage(token, "protect");
        reject("protect");
        return ProtectionResultSchema.parse({
          implementation: "passthrough-v1",
          status: "not-implemented",
          input: value.optimization,
        });
      },
    },
    verifier: {
      async verify(value, token) {
        tokenForStage(token, "verify");
        reject("verify");
        return VerificationResultSchema.parse({
          implementation: "passthrough-v1",
          status: "not-implemented",
          decision: "not-evaluated",
          verificationScore: null,
          input: value.protection,
        });
      },
    },
    score: {
      async score(value, token) {
        tokenForStage(token, "score");
        reject("score");
        assert.deepEqual(value.optimization?.classificationEnvelope, envelope);
        assert.deepEqual(value.preparedContext, value.optimization?.noise.preparedContext);
        assert.deepEqual(value.optimization?.orderedStageOutcomes, [
          "classify",
          "analyze",
          "optimize-noise",
          "optimize-gap",
          "optimize-conflict",
        ]);
        return scoreWithLegacySufficiency(value, token);
      },
    },
    publisher: {
      async publish() {
        events.push("publish");
        reject("publish");
      },
    },
  };
}

test("runs the binary classification, original analysis, stages, score, and publication in order", async () => {
  const fixtureValue = fixture();
  const events: string[] = [];
  const result = await runContextPipeline(
    fixtureValue.input,
    dependencies(fixtureValue, events, { includeFindings: true }),
  );

  assert.deepEqual(events, ["classify", "analyze", "optimize", "protect", "verify", "score", "publish"]);
  assert.equal(result.body.classificationEnvelope?.binary.label, "ci_failure");
  assert.equal(result.body.classification.classifierVersion, "binary-workflow-rules-v2");
  assert.equal(result.body.optimization.gapFindings.length, 1);
  assert.equal(result.body.optimization.conflictFindings.length, 1);
  assert.deepEqual(result.body.contextAssessment, {
    schemaVersion: 1,
    classification: "ci_failure",
    intentConfidence: 0.9,
    reason: "Fixture classification.",
    tokens: { original: 138, final: 138, reduced: 0, reducedPercent: 0 },
    signals: [
      { id: "CQ-01", hit: false, outcome: "not-detected" },
      { id: "CQ-02", hit: false, outcome: "not-detected" },
      { id: "CQ-03", hit: true, outcome: "detected" },
      { id: "CQ-04", hit: false, outcome: "not-detected" },
      { id: "CQ-05", hit: false, outcome: "not-applicable" },
      { id: "CQ-06", hit: true, outcome: "detected" },
      { id: "CQ-07", hit: true, outcome: "detected" },
    ],
    missingOrIncompleteEvidence: [{
      findingId: "CQ-03-finding",
      detectorId: "CQ-03",
      requirement: "original-capture",
      status: "partial",
      description: "Incomplete evidence for original-capture.",
      suggestedNextEvidence: ["Capture the complete original run output."],
    }],
  });
  assert.equal(result.body.verification.status, "not-implemented");
  assert.equal(result.body.legacyScore.method, "evidence-sufficiency-v1");
  assert.equal(result.digest.startsWith("sha256:"), true);
});

test("cancellation after every phase prevents later phases and publication", async (t) => {
  for (const phase of ["classify", "analyze", "optimize", "protect", "verify", "score"]) {
    await t.test(phase, async () => {
      const fixtureValue = fixture();
      const events: string[] = [];
      const controller = new AbortController();
      const deps = dependencies(fixtureValue, events, { abortAfter: phase }, controller);
      await assert.rejects(
        runContextPipeline(fixtureValue.input, deps, { signal: controller.signal }),
        { name: "AbortError" },
      );
      assert.equal(events.includes("publish"), false);
    });
  }
});

test("rejected and malformed stage outputs fail without publishing", async () => {
  const fixtureValue = fixture();
  const rejectedEvents: string[] = [];
  await assert.rejects(
    runContextPipeline(fixtureValue.input, dependencies(fixtureValue, rejectedEvents, { rejectAt: "optimize" })),
    /optimize rejected/,
  );
  assert.equal(rejectedEvents.includes("publish"), false);

  const malformedEvents: string[] = [];
  const malformed: ContextPipelineDependencies = {
    ...dependencies(fixtureValue, malformedEvents),
    classifier: {
      async classify() {
        return { label: "not-a-classification" } as never;
      },
    },
  };
  await assert.rejects(
    runContextPipeline(fixtureValue.input, malformed),
  );
  assert.equal(malformedEvents.includes("publish"), false);
});
