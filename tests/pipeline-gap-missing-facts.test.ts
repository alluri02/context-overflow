import assert from "node:assert/strict";
import test from "node:test";
import {
  BinaryWorkflowClassificationSchema,
  IntakeOutputSchema,
  createPipelineClassificationEnvelope,
  countTokens,
  hashText,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import { analyzeOriginalSources } from "@context-overflow/evidence";
import { evaluateGap, prepareNoise } from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore } from "./reduction-helpers.ts";

function input(content: string, label: "ci_failure" | "bug_fix" = "ci_failure") {
  const base = intakeOf([{ id: "run", content }], "diagnose");
  const intake = IntakeOutputSchema.parse({ ...base, request: label === "ci_failure" ? "Fix the failed CI run." : "Fix the runtime bug." });
  const artifact = intake.sources[0]!.artifact;
  const binary = BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v2",
    label,
    confidence: 0.9,
    decisionType: "score",
    ciScore: label === "ci_failure" ? 10 : 0,
    bugFixScore: label === "bug_fix" ? 10 : 0,
    matchedFeatures: [],
    ambiguous: false,
    reason: "Fixture",
    inputBinding: {
      taskHash: hashText(intake.request!),
      sourceBindings: [{ id: artifact.id, hash: artifact.hash }],
    },
  });
  const classification = createPipelineClassificationEnvelope(binary);
  return { intake, classification };
}

async function gapFor(
  content: string,
  label: "ci_failure" | "bug_fix" = "ci_failure",
  exactSourceBlocks?: readonly string[],
) {
  const fixture = input(content, label);
  const originalAnalysis = analyzeOriginalSources({
    intake: fixture.intake,
    classification: fixture.classification,
    ...(exactSourceBlocks === undefined ? {} : { exactSourceBlocks }),
  });
  const noise = await prepareNoise({
    intake: fixture.intake,
    classification: {
      schemaVersion: 1,
      classifierVersion: "workflow-rules-v1",
      status: "classified",
      workflow: label === "ci_failure" ? "ci-failure" : "runtime-failure",
      task: { presence: "present", hash: hashText(fixture.intake.request!) },
      taskHash: hashText(fixture.intake.request!),
      sourceBindings: [{ sourceId: "run", hash: fixture.intake.sources[0]!.artifact.hash }],
      candidates: [label === "ci_failure" ? "ci-failure" : "runtime-failure"],
      reasonCodes: ["fixture"],
      citations: [{ kind: "task", sourceId: null, range: null, reasonCode: "fixture" }],
      evidenceContract: {
        schemaVersion: 1,
        workflow: label === "ci_failure" ? "ci-failure" : "runtime-failure",
        requirements: [{
          requirementId: label === "ci_failure" ? "assertion-values" : "nested-cause",
          applicability: "always",
          failureScope: "failure",
          sourceScope: "named-source",
          description: label === "ci_failure"
            ? "Expected and received assertion values."
            : "The nested cause for the failure.",
        }],
      },
    },
    evidenceContract: null,
    originalAnalysis,
    store: new MemoryStore(),
  });
  return {
    originalAnalysis,
    noise,
    result: evaluateGap({
      originalAnalysis,
      noise,
      evidenceContract: {
        schemaVersion: 1,
        workflow: label === "ci_failure" ? "ci-failure" : "runtime-failure",
        requirements: [{
          requirementId: label === "ci_failure" ? "assertion-values" : "nested-cause",
          applicability: "always",
          failureScope: "failure",
          sourceScope: "named-source",
          description: label === "ci_failure"
            ? "Expected and received assertion values."
            : "The nested cause for the failure.",
        }],
      },
    }),
  };
}

test("CQ-06 keeps expected and received values failure-local", async () => {
  const { result } = await gapFor([
    "FAIL first test",
    "Expected: one",
    "FAIL second test",
    "Received: two",
  ].join("\n"));
  const findings = result.gapFindings.filter((finding) => finding.detectorId === "CQ-06");
  assert.equal(result.gapEvaluations[1]?.outcome, "detected");
  assert.equal(findings.length, 2);
  assert.deepEqual(new Set(findings.map((finding) => finding.failure?.failureId)).size, 2);
  assert.ok(findings.every((finding) => finding.suggestedNextEvidence.length > 0));
});

test("CQ-06 reports an absent nested cause and does not use another failure's cause", async () => {
  const { result } = await gapFor([
    "FAIL first",
    "Error: outer failure",
    "FAIL second",
    "Caused by: RootError: inner failure",
  ].join("\n"), "bug_fix");
  const findings = result.gapFindings.filter((finding) => finding.detectorId === "CQ-06");
  assert.equal(result.gapEvaluations[1]?.outcome, "detected");
  assert.ok(findings.some((finding) => finding.failure?.failureId.endsWith(":1")));
  assert.ok(findings.every((finding) => finding.suggestedNextEvidence.every((suggestion) => !/rerun|fetch|read|execute|run/i.test(suggestion))));
});

test("CQ-06 preserves a named-but-absent source as a source-local gap", async () => {
  const { result } = await gapFor("FAIL first\nError: missing.ts:4\n", "bug_fix");
  const findings = result.gapFindings.filter((finding) => finding.detectorId === "CQ-06");
  assert.ok(findings.some((finding) => finding.requirementId === "nested-cause" || finding.requirementId === "implicated-source"));
  assert.ok(findings.every((finding) => finding.citations.every((citation) => citation.artifactId === "run")));
});

test("CQ-06 clears only the matching supplied named source", async () => {
  const fixture = input("FAIL first\nError: app.ts:4\n", "bug_fix");
  const appEntry = intakeOf([{ id: "app", content: "export const value = 1;\n" }], "diagnose").sources[0]!;
  const app = appEntry.artifact;
  const intake = IntakeOutputSchema.parse({
    ...fixture.intake,
    sources: [
      {
        ...fixture.intake.sources[0]!,
        artifact: { ...fixture.intake.sources[0]!.artifact, name: "run.log" },
      },
      {
        artifact: { ...app, name: "app.ts" },
        classification: appEntry.classification,
        tokenCount: countTokens(app.content, utf8EstimateTokenizer),
      },
    ],
  });
  const classification = createPipelineClassificationEnvelope(BinaryWorkflowClassificationSchema.parse({
    ...fixture.classification.binary,
    inputBinding: {
      taskHash: hashText(intake.request!),
      sourceBindings: intake.sources.map(({ artifact }) => ({ id: artifact.id, hash: artifact.hash })),
    },
  }));
  const originalAnalysis = analyzeOriginalSources({ intake, classification });
  const noise = await prepareNoise({
    intake,
    classification: {
      schemaVersion: 1,
      classifierVersion: "workflow-rules-v1",
      status: "classified",
      workflow: "runtime-failure",
      task: { presence: "present", hash: hashText(intake.request!) },
      taskHash: hashText(intake.request!),
      sourceBindings: intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash })),
      candidates: ["runtime-failure"],
      reasonCodes: ["fixture"],
      citations: [{ kind: "task", sourceId: null, range: null, reasonCode: "fixture" }],
      evidenceContract: {
        schemaVersion: 1,
        workflow: "runtime-failure",
        requirements: [{
          requirementId: "implicated-source",
          applicability: "always",
          failureScope: "failure",
          sourceScope: "named-source",
          description: "The named source artifact.",
        }],
      },
    },
    evidenceContract: null,
    originalAnalysis,
    store: new MemoryStore(),
  });
  const result = evaluateGap({
    originalAnalysis,
    noise,
    evidenceContract: {
      schemaVersion: 1,
      workflow: "runtime-failure",
      requirements: [{
        requirementId: "implicated-source",
        applicability: "always",
        failureScope: "failure",
        sourceScope: "named-source",
        description: "The named source artifact.",
      }],
    },
  });
  assert.equal(result.gapEvaluations[1]?.outcome, "not-detected");
  assert.equal(result.gapFindings.filter((finding) => finding.detectorId === "CQ-06").length, 0);
});

test("file supply is distinct from capture repair and does not clear CQ-03", async () => {
  const content = [
    "FAIL first",
    "Error: missing.ts:4",
    "Output truncated: additional detail was not captured.",
  ].join("\n");
  const suppliedFile = "export const value = 1;\n";
  const { result } = await gapFor(content, "bug_fix", [suppliedFile]);
  assert.equal(result.gapEvaluations[0]?.outcome, "detected");
  assert.equal(result.observations[0]?.evidenceOrigin, "capture-repaired");
  assert.ok(result.gapFindings.some((finding) => finding.detectorId === "CQ-03"));
});

test("binary routing is observational input, not a score, and Noise identity is unchanged", async () => {
  const { noise, result } = await gapFor("FAIL first\nError: first\n", "ci_failure");
  assert.equal(result.gapEvaluations[1]?.category, "gap");
  assert.equal(result.noise, noise);
  assert.deepEqual(result.noise, noise);
  assert.equal(result.noise.reducedTextHash, noise.reducedTextHash);
});
