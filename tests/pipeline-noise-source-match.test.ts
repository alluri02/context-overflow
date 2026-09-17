import assert from "node:assert/strict";
import test from "node:test";
import {
  BinaryWorkflowClassificationSchema,
  OriginalAnalysisSchema,
  createPipelineClassificationEnvelope,
  deriveSourceMatches,
  evidenceIdFor,
  hashText,
  createSourceIndex,
  type IntakeOutput,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";
import { prepareNoise } from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore } from "./reduction-helpers.ts";

function envelope(intake: IntakeOutput) {
  return createPipelineClassificationEnvelope(BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v2",
    label: "bug_fix",
    confidence: 0.8,
    decisionType: "score",
    ciScore: 1,
    bugFixScore: 2,
    matchedFeatures: [],
    ambiguous: false,
    reason: "Fixture",
    inputBinding: {
      taskHash: null,
      sourceBindings: intake.sources.map(({ artifact }) => ({ id: artifact.id, hash: artifact.hash })),
    },
  }));
}

test("CQ-01 consumes exact source facts without inventing a mitigation", async () => {
  const intake = intakeOf([{ id: "log", content: "FAIL source-linked output\n" }], "diagnose");
  const analysis = analyzeOriginalSources({
    intake,
    classification: envelope(intake),
    exactSourceBlocks: [intake.sources[0]!.artifact.content],
  });
  const result = await prepareNoise({
    intake,
    classification: {
      schemaVersion: 1,
      classifierVersion: "workflow-rules-v1",
      status: "classified",
      workflow: "unit-test-failure",
      task: { presence: "absent", hash: null },
      taskHash: null,
      sourceBindings: intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash })),
      candidates: ["unit-test-failure"],
      reasonCodes: ["fixture"],
      citations: [{ kind: "task", sourceId: null, range: null, reasonCode: "fixture" }],
      evidenceContract: {
        schemaVersion: 1,
        workflow: "unit-test-failure",
        requirements: [{
          requirementId: "failure",
          applicability: "always",
          failureScope: "workflow",
          sourceScope: "any-source",
          description: "The captured failure",
        }],
      },
    },
    originalAnalysis: analysis,
    evidenceContract: {
      schemaVersion: 1,
      workflow: "unit-test-failure",
      requirements: [{
        requirementId: "failure",
        applicability: "always",
        failureScope: "workflow",
        sourceScope: "any-source",
        description: "The captured failure",
      }],
    },
    store: new MemoryStore(),
  });
  const cq01 = result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-01");
  assert.equal(cq01?.outcome, "detected");
  assert.deepEqual(cq01?.reasonCodes, ["exact-content-match"]);
  assert.ok(cq01?.observedFactReferences.includes("log"));
  assert.deepEqual(cq01?.appliedTransformationIds, []);
  assert.equal(result.reducedTextHash, result.canonicalPreparationBinding.preparedTextHash);
  assert.deepEqual(result.compression.operations.map(({ transformationId }) => transformationId),
    result.cqEvaluations.find(({ detectorId }) => detectorId === "CQ-04")?.appliedTransformationIds);
});

test("CQ-01 preserves honest ambiguity, no-match and unavailable states", () => {
  const index = createSourceIndex("src/app.ts");
  const span = {
    id: evidenceIdFor("log", index.rangeFor(0, 10), "path"),
    artifactId: "log",
    range: index.rangeFor(0, 10),
    content: "src/app.ts",
    category: "path" as const,
    confidence: 0.9,
    protectionReason: "fixture",
    hash: hashText("src/app.ts"),
  };
  const ambiguous = deriveSourceMatches([span], [{ id: "one", name: "src/app.ts" }, { id: "two", name: "app.ts" }]);
  assert.equal(ambiguous.status, "ambiguous");
  assert.deepEqual(ambiguous.matches[0]?.sourceIds, ["one", "two"]);
  const none = deriveSourceMatches([span], [{ id: "other", name: "other.ts" }]);
  assert.equal(none.status, "none");
  assert.deepEqual(none.unmatchedEvidenceIds, [span.id]);

  const intake = intakeOf([{ id: "log", content: "FAIL no source\n" }], "diagnose");
  const analysis = analyzeOriginalSources({ intake, classification: envelope(intake) });
  const unavailable = OriginalAnalysisSchema.parse({
    ...analysis,
    projection: {
      ...analysis.projection!,
      sourceMatches: {
        ...analysis.projection!.sourceMatches,
        status: "none",
        matches: [],
        unmatchedEvidenceIds: [],
        exactContentMatches: [],
        coverage: { totalPathEvidence: 100, observedPathEvidence: 64, truncated: true },
        unavailable: true,
        unavailableReason: "Source association facts were unavailable.",
      },
    },
  });
  assert.equal(unavailable.projection!.sourceMatches.unavailable, true);
  assert.equal(unavailable.projection!.sourceMatches.coverage.truncated, true);
});
