import assert from "node:assert/strict";
import test from "node:test";
import {
  BinaryWorkflowClassificationSchema,
  IntakeOutputSchema,
  createPipelineClassificationEnvelope,
  hashText,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";
import { evaluateGap } from "@context-overflow/reducer";
import { prepareNoise } from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore } from "./reduction-helpers.ts";

function makeInput(content: string, id = "log") {
  const baseIntake = intakeOf([{ id, content }], "diagnose");
  const intake = IntakeOutputSchema.parse({
    ...baseIntake,
    request: "Diagnose the failed CI build.",
  });
  const artifact = intake.sources[0]!.artifact;
  const classification = createPipelineClassificationEnvelope(BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v1",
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
  const taskHash = hashText(intake.request!);
  const sources = intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash }));
  const workflow = {
    schemaVersion: 1 as const,
    classifierVersion: "workflow-rules-v1" as const,
    status: "classified" as const,
    workflow: "ci-failure" as const,
    task: { presence: "present" as const, hash: taskHash },
    taskHash,
    sourceBindings: sources,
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
  return { intake, classification, workflow };
}

async function runGap(content: string) {
  const input = makeInput(content);
  const originalAnalysis = analyzeOriginalSources(input);
  const noise = await prepareNoise({
    intake: input.intake,
    classification: input.workflow,
    evidenceContract: input.workflow.evidenceContract,
    originalAnalysis,
    store: new MemoryStore(),
  });
  return { originalAnalysis, noise, result: evaluateGap({ originalAnalysis, noise }) };
}

test("CQ-03 observes explicit truncation without blocking and forwards Noise identically", async () => {
  const { noise, result } = await runGap([
    "Tests 2 failed",
    "FAIL first",
    "Error: first",
    "Output truncated: additional detail was not captured.",
  ].join("\n"));
  assert.equal(result.gapEvaluations[0]?.outcome, "detected");
  assert.ok(result.gapFindings.some((finding) => finding.factKind === "original-capture"));
  assert.equal(result.noise, noise);
  assert.deepEqual(result.noise, noise);
  assert.equal(result.noise.reducedTextHash, noise.reducedTextHash);
  assert.deepEqual(result.noise.compression, noise.compression);
});

test("CQ-03 compares compatible failure counts but does not mix test-file units", async () => {
  const compatible = await runGap("Tests 2 failed\nFAIL one\nFAIL two\n");
  assert.equal(compatible.result.gapEvaluations[0]?.outcome, "not-detected");
  const compatibleGap = await runGap("Tests 2 failed\nFAIL one\n");
  assert.equal(compatibleGap.result.gapEvaluations[0]?.outcome, "detected");
  const incompatible = await runGap("Test Files 2 failed\nFAIL one\n");
  assert.equal(incompatible.result.gapEvaluations[0]?.outcome, "not-detected");
});

test("CQ-03 preserves unknown and unsupported capture as insufficient evidence", async () => {
  const { result } = await runGap("just notes with no supported diagnostic facts");
  assert.equal(result.gapEvaluations[0]?.outcome, "insufficient-evidence");
  assert.ok(result.gapEvaluations[0]?.reasonCodes.includes("parser-coverage-unknown"));
});

test("CQ-03 observations retain source-local citations and never call retrieval or tools", async () => {
  const { originalAnalysis, result } = await runGap("FAIL first\nError: first\n");
  const sourceIds = new Set(originalAnalysis.sources.map(({ sourceId }) => sourceId));
  for (const finding of result.gapFindings) {
    assert.ok(finding.citations.every((citation) => sourceIds.has(citation.artifactId)));
  }
  assert.equal(result.gapEvaluations[0]?.appliedTransformationIds.length, 0);
});
