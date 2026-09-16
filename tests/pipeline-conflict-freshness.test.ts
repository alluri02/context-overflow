import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  AuthorizedSourceComparisonSchema,
  BinaryWorkflowClassificationSchema,
  createPipelineClassificationEnvelope,
  hashText,
  type AuthorizedSourceComparison,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";
import { evaluateConflict, prepareNoise } from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore } from "./reduction-helpers.ts";

function comparison(
  status: "equal" | "mismatch" | "not-compared" | "unavailable" | "malformed",
  capturedHash: string,
  currentHash = capturedHash,
) : AuthorizedSourceComparison {
  const base = {
    captured: { sourceId: "log", hash: capturedHash },
    current: { sourceId: "current-log", hash: currentHash },
    capturedFacts: { revision: "run-1", environment: { provider: "fixture" } },
    currentFacts: { revision: "run-2", environment: { provider: "fixture" } },
  };
  if (status === "equal" || status === "mismatch") return { ...base, status };
  return { ...base, status, reason: `Fixture ${status} observation.` };
}

async function fixture(observation?: ReturnType<typeof comparison>) {
  const intake = intakeOf([{ id: "log", content: "FAIL stale source\nError: captured failure\n" }], "diagnose");
  const classification = createPipelineClassificationEnvelope(BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v1",
    label: "ci_failure",
    confidence: 0.9,
    decisionType: "score",
    ciScore: 3,
    bugFixScore: 1,
    matchedFeatures: [],
    ambiguous: false,
    reason: "Fixture",
    inputBinding: { taskHash: null, sourceBindings: [{ id: "log", hash: intake.sources[0]!.artifact.hash }] },
  }));
  const originalAnalysis = analyzeOriginalSources({
    intake,
    classification,
    ...(observation === undefined ? {} : { authorizedSourceComparisons: [observation] }),
  });
  const workflowClassification = {
    schemaVersion: 1 as const,
    classifierVersion: "workflow-rules-v1" as const,
    status: "classified" as const,
    workflow: "ci-failure" as const,
    task: { presence: "absent" as const, hash: null },
    taskHash: null,
    sourceBindings: [{ sourceId: "log", hash: intake.sources[0]!.artifact.hash }],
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
  const noise = await prepareNoise({
    intake,
    classification: workflowClassification,
    evidenceContract: workflowClassification.evidenceContract,
    originalAnalysis,
    store: new MemoryStore(),
  });
  return { originalAnalysis, noise };
}

test("CQ-07 reports an authorized equal comparison without a finding", async () => {
  const hash = (await fixture()).originalAnalysis.sources[0]!.hash;
  const { originalAnalysis, noise } = await fixture(comparison("equal", hash));
  const result = evaluateConflict({ originalAnalysis, noise });
  assert.equal(result.conflictEvaluations[0]?.outcome, "not-detected");
  assert.deepEqual(result.conflictEvaluations[0]?.reasonCodes, ["authorized-source-match"]);
  assert.deepEqual(result.conflictFindings, []);
  assert.deepEqual(result.observations[0]?.captured, { sourceId: "log", hash });
  assert.deepEqual(result.observations[0]?.current, { sourceId: "current-log", hash });
});

test("CQ-07 reports an authorized mismatch, preserves identities, and never blocks Noise", async () => {
  const capturedHash = (await fixture()).originalAnalysis.sources[0]!.hash;
  const { originalAnalysis, noise } = await fixture(comparison("mismatch", capturedHash, hashText("current")));
  const result = evaluateConflict({ originalAnalysis, noise });
  assert.equal(result.conflictEvaluations[0]?.outcome, "detected");
  assert.equal(result.conflictFindings[0]?.factKind, "source-freshness-mismatch");
  assert.equal(result.conflictFindings[0]?.citations[0]?.artifactId, "log");
  assert.equal(result.noise, noise);
  assert.equal(result.noise.reducedTextHash, noise.reducedTextHash);
});

test("not-compared and unavailable are insufficient evidence, never fresh", async () => {
  const hash = (await fixture()).originalAnalysis.sources[0]!.hash;
  for (const status of ["not-compared", "unavailable"] as const) {
    const { originalAnalysis, noise } = await fixture(comparison(status, hash));
    const result = evaluateConflict({ originalAnalysis, noise });
    assert.equal(result.conflictEvaluations[0]?.outcome, "insufficient-evidence");
    assert.match(result.conflictEvaluations[0]?.reasonCodes[0] ?? "", /source-comparison/);
  }
});

test("review-style bindings without a supplied comparison remain not compared", async () => {
  const { originalAnalysis, noise } = await fixture();
  const result = evaluateConflict({ originalAnalysis, noise });
  assert.equal(result.conflictEvaluations[0]?.outcome, "insufficient-evidence");
  assert.deepEqual(result.conflictEvaluations[0]?.reasonCodes, ["source-comparison-not-supplied"]);
});

test("malformed comparison state is explicit and invalid hashes/provenance are rejected", async () => {
  const hash = (await fixture()).originalAnalysis.sources[0]!.hash;
  const { originalAnalysis, noise } = await fixture(comparison("malformed", hash));
  assert.equal(evaluateConflict({ originalAnalysis, noise }).conflictEvaluations[0]?.outcome, "error");
  assert.equal(AuthorizedSourceComparisonSchema.safeParse(comparison("equal", hash, hashText("other"))).success, false);
  assert.throws(
    () => analyzeOriginalSources({
      intake: intakeOf([{ id: "log", content: "FAIL\n" }]),
      classification: createPipelineClassificationEnvelope(BinaryWorkflowClassificationSchema.parse({
        schemaVersion: 1,
        classifierVersion: "binary-workflow-rules-v1",
        label: "ci_failure",
        confidence: 0.9,
        decisionType: "score",
        ciScore: 3,
        bugFixScore: 1,
        matchedFeatures: [],
        ambiguous: false,
        reason: "Fixture",
        inputBinding: { taskHash: null, sourceBindings: [{ id: "log", hash: intakeOf([{ id: "log", content: "FAIL\n" }]).sources[0]!.artifact.hash }] },
      })),
      authorizedSourceComparisons: [comparison("equal", hash)],
    }),
    /Captured comparison source/,
  );
});

test("CQ-07 has no live source-read or host dependency", async () => {
  const source = await readFile(new URL("../packages/reducer/src/conflict.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /node:(?:fs|net|http|path)/);
  assert.doesNotMatch(source, /\b(?:fetch|readFile|host|model|retrieve)\b/);
});
