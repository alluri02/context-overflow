import assert from "node:assert/strict";
import test from "node:test";
import {
  AssessmentBodySchema,
  CompressionMetadataSchema,
  EvaluationOutcomeSchema,
  FindingSchema,
  NoiseResultSchema,
  OptimizationResultSchema,
  PipelineAssessmentSchema,
  PreparedContextSchema,
  ProtectionResultSchema,
  VerificationResultSchema,
  WorkflowClassificationSchema,
  BinaryWorkflowClassificationSchema,
  PipelineClassificationEnvelopeSchema,
  createPipelineClassificationEnvelope,
  hashText,
  sourceRangeFor,
  utf8EstimateTokenizer,
  countTokens,
  type VerificationInput,
} from "@context-overflow/core";
import { createArtifact } from "@context-overflow/core";

const text = "failure at app.ts:1\n";
const range = sourceRangeFor(text, 0, text.length);
const artifact = createArtifact({
  id: "log",
  type: "log",
  name: "log",
  content: text,
  timestamp: null,
  metadata: {},
});
const task = "Fix the failing test";
const taskHash = hashText(task);
const tokenizer = utf8EstimateTokenizer;
const before = countTokens(text, tokenizer);
const after = countTokens(text, tokenizer);
const taskBinding = { presence: "present" as const, hash: taskHash };
const sourceBinding = { sourceId: artifact.id, hash: artifact.hash };
const sourceReference = { artifactId: artifact.id, range };

const classification = {
  schemaVersion: 1 as const,
  classifierVersion: "workflow-rules-v1" as const,
  status: "classified" as const,
  workflow: "unit-test-failure" as const,
  task: taskBinding,
  taskHash,
  sourceBindings: [sourceBinding],
  candidates: ["unit-test-failure" as const],
  reasonCodes: ["test-failure"],
  citations: [{ kind: "task" as const, sourceId: null, range: null, reasonCode: "test-failure" }],
  evidenceContract: {
    schemaVersion: 1 as const,
    workflow: "unit-test-failure" as const,
    requirements: [{
      requirementId: "failing-test",
      applicability: "always" as const,
      failureScope: "failure" as const,
      sourceScope: "named-source" as const,
      description: "The failing test identity",
    }],
  },
};

const intake = {
  schemaVersion: 1 as const,
  request: task,
  intent: {
    method: "deterministic-v1" as const,
    status: "inferred" as const,
    intent: "diagnose" as const,
    candidates: ["diagnose" as const],
    reason: "Failure request",
  },
  sources: [{
    artifact,
    classification: {
      method: "deterministic-v1" as const,
      status: "recognized" as const,
      type: "log" as const,
      candidates: [{ type: "log" as const, signals: ["log"] }],
      reason: "Log source",
    },
    tokenCount: before,
  }],
};

const prepared = PreparedContextSchema.parse({
  schemaVersion: 1,
  method: "reversible-v1",
  caseHandle: `blob:${hashText("case")}`,
  context: {
    schemaVersion: 1,
    id: "context",
    preparedText: text,
    evidenceManifest: [],
    retrievalIndex: [],
    transformations: [],
    warnings: [],
    readiness: { status: "ready" },
  },
  mappings: [],
  evidenceCoverage: [],
  tokenChange: { before, after, delta: 0 },
});

const evaluations = [
  ["CQ-01", "noise"], ["CQ-02", "noise"], ["CQ-04", "noise"], ["CQ-05", "noise"],
  ["CQ-03", "gap"], ["CQ-06", "gap"], ["CQ-07", "conflict"], ["legacy-conflict", "conflict"],
] as const;
const cqEvaluations = evaluations.map(([detectorId, category]) => ({
  detectorId,
  detectorVersion: "detector-v1",
  category,
  outcome: "not-detected" as const,
  reasonCodes: ["not-found"],
  findingIds: [],
  observedFactReferences: [],
  appliedTransformationIds: [],
}));
const noise = {
  originalInputBinding: { task: taskBinding, sources: [sourceBinding] },
  canonicalPreparationBinding: { caseHandle: prepared.caseHandle, preparedTextHash: hashText(text) },
  preparedContext: prepared,
  reducedTextHash: hashText(text),
  cqEvaluations,
  compression: {
    schemaVersion: 1 as const,
    policy: { id: "reversible" as const, version: "v1" as const },
    sources: [sourceBinding],
    task: taskBinding,
    tokenizer: { before, after },
    tokenChange: { before, after, delta: 0 },
    bytes: { before: Buffer.byteLength(text), after: Buffer.byteLength(text) },
    operations: [],
    protectedEvidenceIds: [],
    outcome: "unchanged" as const,
    reasons: ["No safe reduction applied"],
  },
};
const analysis = {
  schemaVersion: 1 as const,
  analysisVersion: "analysis-v1",
  task: taskBinding,
  sources: [sourceBinding],
  citations: [sourceReference],
  failures: [{ failureId: "failure-1", sourceId: artifact.id }],
  observationIds: [],
};
const gapFinding = {
  findingId: "gap-1",
  detectorId: "CQ-06" as const,
  category: "gap" as const,
  authority: "deterministic" as const,
  requirementId: "failing-test",
  factKind: null,
  failure: { failureId: "failure-1", sourceId: artifact.id },
  citations: [sourceReference],
  evidenceCoverage: "absent" as const,
  suggestedNextEvidence: ["Capture the failing assertion values"],
};
const conflictFinding = {
  findingId: "conflict-1",
  detectorId: "CQ-07" as const,
  category: "conflict" as const,
  authority: "deterministic" as const,
  requirementId: null,
  factKind: "freshness",
  failure: null,
  citations: [sourceReference],
  evidenceCoverage: "unknown" as const,
  suggestedNextEvidence: [],
};
const optimization = {
  classification,
  evidenceContract: classification.evidenceContract,
  originalAnalysis: analysis,
  noise,
  gapEvaluations: [cqEvaluations[4]!, cqEvaluations[5]!],
  gapFindings: [gapFinding],
  conflictEvaluations: [cqEvaluations[6]!, cqEvaluations[7]!],
  conflictFindings: [conflictFinding],
  orderedStageOutcomes: ["classify", "analyze", "optimize-noise", "optimize-gap", "optimize-conflict"] as ("classify" | "analyze" | "optimize-noise" | "optimize-gap" | "optimize-conflict")[],
};
const protection = { implementation: "passthrough-v1" as const, status: "not-implemented" as const, input: optimization };
const verification = {
  implementation: "passthrough-v1" as const,
  status: "not-implemented" as const,
  decision: "not-evaluated" as const,
  verificationScore: null,
  input: protection,
};
const legacyScore = {
  method: "evidence-sufficiency-v1" as const,
  schemaVersion: 1 as const,
  intent: "diagnose" as const,
  profile: "diagnose" as const,
  profileSource: "default-diagnose" as const,
  percent: 0,
  score: 0,
  verdict: "insufficient" as const,
  statement: "No evidence score",
  requirements: ["failure-signal", "failure-type", "failure-location", "causal-chain", "implicated-source", "reproduction"].map((id) => ({
    id: id as "failure-signal" | "failure-type" | "failure-location" | "causal-chain" | "implicated-source" | "reproduction",
    label: id,
    weight: 0,
    status: "absent" as const,
    credit: 0,
    observed: 0,
    satisfiedBy: [],
    finding: "Not observed",
    nextAction: null,
  })),
  namedButAbsent: [],
  blockers: ["Insufficient evidence"],
  uncertainty: "Deterministic coverage of required evidence classes, not a probability, a confidence score, a correctness guarantee, or approval to send anything." as const,
};
const assessment = {
  body: {
    schemaVersion: 1 as const,
    policy: {
      classifierVersion: "workflow-rules-v1" as const,
      analysisVersion: "analysis-v1" as const,
      reductionPolicy: { id: "reversible" as const, version: "v1" as const },
      protectionVersion: "passthrough-v1" as const,
      verificationVersion: "passthrough-v1" as const,
    },
    task: taskBinding,
    sources: [sourceBinding],
    preparation: { caseHandle: prepared.caseHandle, preparedTextHash: hashText(text) },
    classification,
    originalAnalysis: analysis,
    optimization,
    protection,
    verification,
    legacyScore,
    scoreSource: "legacy-sufficiency-v1" as const,
    projection: { kind: "manual" as const, policyVersion: "projection-v1", textHash: hashText(text), text },
    baseReviewBinding: { generation: "00000000-0000-4000-8000-000000000001", revision: 1, preparation: { caseHandle: prepared.caseHandle, preparedTextHash: hashText(text) } },
  },
  digest: hashText(JSON.stringify({ schemaVersion: 1 })),
};

test("representative classified, unchanged, gap, conflict, and placeholders validate", () => {
  assert.equal(WorkflowClassificationSchema.parse(classification).status, "classified");
  assert.equal(WorkflowClassificationSchema.parse({ ...classification, status: "ambiguous", workflow: null, candidates: ["unit-test-failure"], evidenceContract: null }).status, "ambiguous");
  assert.equal(WorkflowClassificationSchema.parse({ ...classification, status: "unsupported", workflow: null, candidates: [], evidenceContract: null }).status, "unsupported");
  assert.equal(NoiseResultSchema.parse(noise).compression.outcome, "unchanged");
  assert.equal(OptimizationResultSchema.parse(optimization).gapFindings.length, 1);
  assert.equal(OptimizationResultSchema.parse({
    ...optimization,
    noise: {
      ...noise,
      compression: {
        ...noise.compression,
        outcome: "reduced",
        operations: [{
          transformationId: "transform-1",
          operation: "reduce-boilerplate" as const,
          cq: "CQ-04" as const,
          reason: "Removed repeated boilerplate",
          originalRanges: [sourceReference],
          retrievalHandles: [prepared.caseHandle],
          retainedRepresentatives: [sourceReference],
        }],
      },
    },
  }).noise.compression.outcome, "reduced");
  assert.equal(ProtectionResultSchema.parse(protection).status, "not-implemented");
  assert.equal(VerificationResultSchema.parse(verification).decision, "not-evaluated");
  assert.equal(AssessmentBodySchema.parse(assessment.body).scoreSource, "legacy-sufficiency-v1");
  assert.equal(PipelineAssessmentSchema.parse(assessment).body.schemaVersion, 1);
});

test("binary classifier envelope preserves the classifier and routes without duplicating it", () => {
  const binary = BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v1",
    label: "ci_failure",
    confidence: 0.82,
    decisionType: "score",
    ciScore: 12,
    bugFixScore: 2,
    matchedFeatures: [],
    ambiguous: false,
    reason: "The strongest supported evidence favors an automated CI failure.",
    inputBinding: { taskHash: null, sourceBindings: [] },
  });

  test("binary envelope assessments bind policy identity without invalidating legacy workflow policy records", () => {
    const binary = BinaryWorkflowClassificationSchema.parse({
      schemaVersion: 1,
      classifierVersion: "binary-workflow-rules-v1",
      label: "bug_fix",
      confidence: 0.5,
      decisionType: "fallback",
      ciScore: 0,
      bugFixScore: 0,
      matchedFeatures: [],
      ambiguous: true,
      reason: "Inconclusive; conservative bug-fix fallback.",
      inputBinding: { taskHash: null, sourceBindings: [] },
    });
    const envelope = createPipelineClassificationEnvelope(binary);
    const binaryBody = {
      ...assessment.body,
      classificationEnvelope: envelope,
      policy: { ...assessment.body.policy, classifierVersion: "binary-workflow-rules-v1" as const },
    };
    assert.equal(AssessmentBodySchema.safeParse(binaryBody).success, true);
    assert.equal(AssessmentBodySchema.safeParse({
      ...binaryBody,
      policy: { ...binaryBody.policy, classifierVersion: "workflow-rules-v1" as const },
    }).success, false);
    assert.equal(AssessmentBodySchema.safeParse({
      ...assessment.body,
      policy: { ...assessment.body.policy, classifierVersion: "binary-workflow-rules-v1" as const },
    }).success, false);
    assert.equal(AssessmentBodySchema.safeParse(assessment.body).success, true);
  });
  const envelope = createPipelineClassificationEnvelope(binary);
  assert.deepEqual(envelope.binary, binary);
  assert.deepEqual(envelope.routing, { policyVersion: "binary-routing-v1", kind: "ci-failure" });
  assert.equal(PipelineClassificationEnvelopeSchema.safeParse(envelope).success, true);
  assert.equal(PipelineClassificationEnvelopeSchema.safeParse({
    ...envelope,
    routing: { ...envelope.routing, kind: "bug-fix" },
  }).success, false);
  assert.equal(PipelineClassificationEnvelopeSchema.safeParse({
    ...envelope,
    schemaVersion: 2,
  }).success, false);
});

test("invalid discriminants, duplicates, versions, ranges, operations, bindings, and recursive digests reject", () => {
  assert.equal(WorkflowClassificationSchema.safeParse({ ...classification, status: "unsupported", workflow: "runtime-failure" }).success, false);
  assert.equal(WorkflowClassificationSchema.safeParse({ ...classification, candidates: ["unit-test-failure", "ci-failure"] }).success, false);
  assert.equal(WorkflowClassificationSchema.safeParse({ ...classification, taskHash: null }).success, false);
  assert.equal(WorkflowClassificationSchema.safeParse({ ...classification, sourceBindings: [sourceBinding, sourceBinding] }).success, false);
  assert.equal(NoiseResultSchema.safeParse({ ...noise, compression: { ...noise.compression, policy: { id: "reversible", version: "future-v9" } } }).success, false);
  assert.equal(NoiseResultSchema.safeParse({ ...noise, preparedContext: { ...prepared, context: { ...prepared.context, schemaVersion: 99 } } }).success, false);
  assert.equal(NoiseResultSchema.safeParse({ ...noise, compression: { ...noise.compression, operations: [{ transformationId: "x", operation: "unsupported", cq: "CQ-01", reason: "bad", originalRanges: [sourceReference], retrievalHandles: [], retainedRepresentatives: [] }] } }).success, false);
  assert.equal(NoiseResultSchema.safeParse({ ...noise, reducedTextHash: hashText("different") }).success, false);
  assert.equal(WorkflowClassificationSchema.safeParse({ ...classification, citations: [{ kind: "source", sourceId: artifact.id, range: { utf16: { start: 9, end: 1 }, utf8: range.utf8 }, reasonCode: "bad" }] }).success, false);
  assert.equal(VerificationResultSchema.safeParse({ ...verification, status: "verified" }).success, false);
  assert.equal(VerificationResultSchema.safeParse({ ...verification, verificationScore: 1 }).success, false);
  assert.equal(PipelineAssessmentSchema.safeParse({ ...assessment, body: { ...assessment.body, digest: assessment.digest } }).success, false);
  assert.equal(EvaluationOutcomeSchema.safeParse("passed").success, false);
  assert.equal(FindingSchema.safeParse({ findingId: "f", detectorId: "CQ-01", category: "noise", authority: "deterministic", requirementId: null, factKind: null, failure: null, citations: [sourceReference], evidenceCoverage: null, suggestedNextEvidence: [] }).success, false);
  assert.equal(CompressionMetadataSchema.safeParse({ ...noise.compression, tokenChange: { ...noise.compression.tokenChange, delta: 1 } }).success, false);
  assert.equal(OptimizationResultSchema.safeParse({ ...optimization, gapFindings: [{ findingId: "duplicate", detectorId: "CQ-03", category: "gap", authority: "deterministic", requirementId: "r", factKind: null, failure: null, citations: [sourceReference], evidenceCoverage: "absent", suggestedNextEvidence: [] }], conflictFindings: [{ findingId: "duplicate", detectorId: "CQ-07", category: "conflict", authority: "deterministic", requirementId: null, factKind: "freshness", failure: null, citations: [sourceReference], evidenceCoverage: "unknown", suggestedNextEvidence: [] }] }).success, false);
});

test("a fake verifier can inspect captured originals, analysis, contract, canonical context, metadata, observations, and policy", () => {
  const input: VerificationInput = {
    capturedIntake: intake,
    originalAnalysis: analysis,
    optimization,
    protection,
    currentReview: assessment.body.baseReviewBinding,
    currentPolicy: assessment.body.policy,
  };
  const observed = [
    input.capturedIntake.request,
    input.originalAnalysis.sources,
    input.optimization.evidenceContract,
    input.optimization.noise.preparedContext.context.preparedText,
    input.optimization.noise.compression,
    input.optimization.gapEvaluations,
    input.optimization.conflictFindings,
    input.currentReview.revision,
    input.currentPolicy.verificationVersion,
  ];
  assert.equal(observed.every((value) => value !== undefined), true);
});
