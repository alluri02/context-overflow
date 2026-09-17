import assert from "node:assert/strict";
import test from "node:test";
import {
  deriveCausalChainFact,
  deriveDependencyContextFact,
  deriveEventSequenceFact,
  deriveEvidenceCompletenessFact,
  deriveEvidenceConsistencyFact,
  deriveFailureLocusFact,
  deriveObservedFailureFact,
  derivePrimaryFailurePointFact,
  deriveRunRelevanceFact,
  deriveTaskIntentFact,
  hashText,
} from "@context-overflow/core";
import type {
  EvidenceCoverageV2PipelineParameterContext,
  EvidenceCoverageV2Provenance,
} from "@context-overflow/core";
import { ingest } from "@context-overflow/intake";
import { runReviewPipeline } from "@context-overflow/review";
import { MemoryReviewStore } from "./review-helpers.ts";

async function parameterContext(): Promise<EvidenceCoverageV2PipelineParameterContext> {
  const store = new MemoryReviewStore();
  const intake = await ingest({
    request: "Diagnose why this CI build failed.",
    sources: [{
      kind: "text",
      id: "build-log",
      content: [
        "CI run 804, job build, step compile",
        "Run: npm run build",
        "app.ts(41,7): error TS2322: Type 'string' is not assignable to type 'number'.",
        "Diagnostic detail: buildValue is declared as number but receives a string literal.",
        "Process completed with exit code 1.",
      ].join("\n"),
    }],
  });
  const { assessment } = await runReviewPipeline({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return {
          kind: "manual",
          policyVersion: "parameter-test-v1",
          text,
          textHash: hashText(text),
        };
      },
    },
  });
  const optimization = assessment.body.optimization;
  const provenance: EvidenceCoverageV2Provenance[] = [
    {
      id: "request-classification",
      kind: "request-classification",
      requestDigest: hashText(JSON.stringify({
        request: intake.request,
        classification: intake.intent,
      })),
      classification: intake.intent,
      requestedOutcome: "ci-diagnosis",
    },
    ...optimization.noise.preparedContext.context.evidenceManifest.slice(0, 16)
      .map((span, index) => ({
        id: `evidence-${index}`,
        kind: "visible-evidence" as const,
        occurrence: {
          evidenceId: span.id,
          sourceId: span.artifactId,
          range: span.range,
          category: span.category,
          hash: span.hash,
        },
      })),
    {
      id: "run-revision",
      kind: "run-revision",
      runId: "run-804",
      failingRevision: "revision-1",
      sourceRevision: "revision-1",
      compatibility: "compatible",
    },
  ];
  const byEvidence = new Map(provenance.flatMap((item) =>
    item.kind === "visible-evidence"
      ? [[item.occurrence.evidenceId, item.id] as const] : []));
  const runRevision = provenance.find((item): item is Extract<
    EvidenceCoverageV2Provenance,
    { kind: "run-revision" }
  > => item.kind === "run-revision");
  return {
    intake,
    envelope: assessment.body.classificationEnvelope!,
    optimization,
    provenance,
    runRevision,
    sourceResolution: undefined,
    evidenceIds: (categories) => optimization.noise.preparedContext.context.evidenceManifest
      .filter((span) => categories === undefined || categories.includes(span.category))
      .map(({ id }) => id),
    evidenceDescriptions: (categories) =>
      optimization.noise.preparedContext.context.evidenceManifest
        .filter((span) => categories.includes(span.category))
        .map(({ content }) => content),
    provenanceIdsForEvidence: (ids) => ids.flatMap((id) => {
      const provenanceId = byEvidence.get(id);
      return provenanceId === undefined ? [] : [provenanceId];
    }),
    evaluation: (detectorId) =>
      [...optimization.gapEvaluations, ...optimization.conflictEvaluations]
        .find((candidate) => candidate.detectorId === detectorId),
  };
}

test("parameters 1 through 10 own deterministic pipeline fact derivation", async () => {
  const context = await parameterContext();
  const facts = [
    deriveTaskIntentFact(context),
    deriveObservedFailureFact(context),
    deriveFailureLocusFact(context),
    deriveCausalChainFact(context),
    deriveEvidenceCompletenessFact(context),
    deriveEvidenceConsistencyFact(context),
    deriveRunRelevanceFact(context),
    deriveEventSequenceFact(context),
    derivePrimaryFailurePointFact(context),
    deriveDependencyContextFact(context),
  ];
  assert.equal(facts.length, 10);
  assert.equal(facts[0] && "desiredOutcomeIdentified" in facts[0]
    ? facts[0].desiredOutcomeIdentified : false, true);
  assert.equal(facts[1] && "completeSignal" in facts[1]
    ? facts[1].completeSignal : false, true);
  assert.ok(facts[2] && "locations" in facts[2] && facts[2].locations.length > 0);
  assert.ok(facts[4] && "criticalOmissions" in facts[4]);
  assert.ok(facts[5] && "conflicts" in facts[5]);
  assert.equal(facts[6] && "targetRunIdentified" in facts[6]
    ? facts[6].targetRunIdentified : false, true);
  assert.ok(facts[7] && "orderedEventCount" in facts[7]);
  assert.deepEqual(facts[8], {
    derivedEvidenceIds: [],
    conflict: false,
    provenanceIds: [],
  });
  assert.deepEqual(facts[9], { conflict: false, provenanceIds: [] });
});
