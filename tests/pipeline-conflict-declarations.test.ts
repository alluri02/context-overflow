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
  evaluateConflict,
  evaluateDeterministicConflict,
  prepareNoise,
} from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore } from "./reduction-helpers.ts";

function workflowInput(content: string) {
  const baseIntake = intakeOf([{ id: "runtime-log", content }], "diagnose");
  const intake = IntakeOutputSchema.parse({
    ...baseIntake,
    request: "Explain this payment worker runtime failure.",
  });
  const artifact = intake.sources[0]!.artifact;
  const classification = createPipelineClassificationEnvelope(BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v1",
    label: "bug_fix",
    confidence: 0.9,
    decisionType: "score",
    ciScore: 0,
    bugFixScore: 5,
    matchedFeatures: [],
    ambiguous: false,
    reason: "Fixture",
    inputBinding: {
      taskHash: hashText(intake.request!),
      sourceBindings: [{ id: artifact.id, hash: artifact.hash }],
    },
  }));
  const taskHash = hashText(intake.request!);
  const sourceBindings = [{ sourceId: artifact.id, hash: artifact.hash }];
  const workflow = {
    schemaVersion: 1 as const,
    classifierVersion: "workflow-rules-v1" as const,
    status: "classified" as const,
    workflow: "runtime-failure" as const,
    task: { presence: "present" as const, hash: taskHash },
    taskHash,
    sourceBindings,
    candidates: ["runtime-failure" as const],
    reasonCodes: ["fixture"],
    citations: [{ kind: "task" as const, sourceId: null, range: null, reasonCode: "fixture" }],
    evidenceContract: {
      schemaVersion: 1 as const,
      workflow: "runtime-failure" as const,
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

async function prepare(content: string) {
  const input = workflowInput(content);
  const originalAnalysis = analyzeOriginalSources(input);
  const noise = await prepareNoise({
    intake: input.intake,
    classification: input.workflow,
    evidenceContract: input.workflow.evidenceContract,
    originalAnalysis,
    store: new MemoryStore(),
  });
  return { originalAnalysis, noise };
}

test("same-run overall result declarations are both cited as legacy conflict", async () => {
  const content = [
    "run_id=worker-17",
    "overall result: passed",
    "overall result: failed",
  ].join("\n");
  const { originalAnalysis, noise } = await prepare(content);
  const declarations = originalAnalysis.projection!.contradictions.declarations;
  assert.equal(declarations.length, 2);
  assert.deepEqual(declarations.map(({ outcome }) => outcome), ["success", "failure"]);
  assert.ok(declarations.every(({ citation }) => content.slice(citation.range.utf16.start, citation.range.utf16.end).includes("overall result:")));
  const result = evaluateDeterministicConflict({ originalAnalysis, noise });
  assert.equal(result.conflictEvaluations[0]?.detectorId, "legacy-conflict");
  assert.equal(result.conflictEvaluations[0]?.outcome, "detected");
  assert.equal(result.conflictFindings.length, 1);
  assert.equal(result.conflictFindings[0]?.citations.length, 3);
  assert.match(result.conflictFindings[0]?.suggestedNextEvidence[0] ?? "", /no outcome is selected/i);
});

test("zero and nonzero exit declarations conflict without selecting a winner", async () => {
  const { originalAnalysis, noise } = await prepare([
    "run_id=worker-18",
    "exit code: 0",
    "exit status: 1",
  ].join("\n"));
  const result = evaluateDeterministicConflict({ originalAnalysis, noise });
  assert.equal(result.conflictEvaluations[0]?.outcome, "detected");
  assert.deepEqual(result.conflictEvaluations[0]?.reasonCodes, ["same-run-contradiction"]);
  assert.deepEqual(result.conflictFindings[0]?.failure, null);
  assert.equal(result.conflictFindings[0]?.factKind, "contradictory-declarations");
});

test("both contradictory declarations survive canonical Noise and Noise identity is unchanged", async () => {
  const { originalAnalysis, noise } = await prepare([
    "worker progress 1",
    "run_id=worker-19",
    "overall result: passed",
    "worker progress 2",
    "overall result: failed",
  ].join("\n"));
  assert.match(noise.preparedContext.context.preparedText, /overall result: passed/);
  assert.match(noise.preparedContext.context.preparedText, /overall result: failed/);
  const conflict = evaluateDeterministicConflict({ originalAnalysis, noise });
  const freshness = evaluateConflict({ originalAnalysis, noise });
  assert.equal(conflict.noise, noise);
  assert.equal(freshness.noise, noise);
  assert.equal(conflict.noise.reducedTextHash, noise.reducedTextHash);
  assert.equal(freshness.noise.reducedTextHash, noise.reducedTextHash);
});

test("different identified runs are not automatically contradictory", async () => {
  const { originalAnalysis, noise } = await prepare([
    "run_id=worker-a",
    "overall result: passed",
    "run_id=worker-b",
    "overall result: failed",
  ].join("\n"));
  const result = evaluateDeterministicConflict({ originalAnalysis, noise });
  assert.equal(result.conflictEvaluations[0]?.outcome, "insufficient-evidence");
  assert.deepEqual(result.conflictFindings, []);
  assert.deepEqual(result.conflictEvaluations[0]?.reasonCodes, ["contradictory-declarations-scope-unknown"]);
});

test("unknown declaration scope remains unknown rather than confirmed conflict", async () => {
  const { originalAnalysis, noise } = await prepare([
    "overall result: passed",
    "overall result: failed",
  ].join("\n"));
  const result = evaluateDeterministicConflict({ originalAnalysis, noise });
  assert.equal(originalAnalysis.projection!.contradictions.declarations.every(({ runId }) => runId === null), true);
  assert.equal(result.conflictEvaluations[0]?.outcome, "insufficient-evidence");
  assert.equal(result.conflictFindings.length, 0);
});
