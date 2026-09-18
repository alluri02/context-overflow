import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  PIPELINE_STAGE_ORDER,
  countTokens,
  hashText,
  scoreSufficiency,
  sourceLines,
  utf8EstimateTokenizer,
  type AuthorizedSourceComparison,
  type IntakeOutput,
  type PipelineAssessment,
  type ReductionOptions,
} from "@context-overflow/core";
import { ingest } from "@context-overflow/intake";
import { retrieveContent, restoreOmission } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import {
  addEvidenceReview,
  createPipelineReceiptSummary,
  loadReview,
  pipelineDiagnostics,
  pipelineMissingFacts,
  pipelineReductionFacts,
  pipelineSourceMatches,
  projectPipelineSummary,
  scoreWithLegacySufficiency,
} from "@context-overflow/review";
import { preparePipelineReview } from "../apps/plugin/dist/pipeline-composition.js";
import { createAutomaticPasteWorkflow } from "../apps/plugin/dist/paste-workflow.js";
import { temporaryDirectory } from "./cli-helpers.ts";
import { assertExactCoverage } from "./reduction-helpers.ts";

interface FixtureSource {
  id: string;
  displayName: string;
  path: string;
  role: string;
  sha256: string;
  byteLength: number;
}

interface FixtureScenario {
  id: string;
  task: { path: string; text: string };
  sources: FixtureSource[];
  expected: {
    workflow: string;
    protectedExcerpts?: { sourceId: string; lineStart: number; lineEnd: number }[];
    omittedRegions?: { sourceId: string; lineStart: number; lineEnd: number }[];
    gapObservations?: { sourceId: string; line?: number; missingDisplayName?: string }[];
    conflictObservations?: { sourceId: string; lineStart: number; lineEnd: number }[];
  };
}

interface FixtureManifest {
  scenarios: FixtureScenario[];
}

interface PreparedFixture {
  scenario: FixtureScenario;
  intake: IntakeOutput;
  store: FileSystemStore;
  review: Awaited<ReturnType<typeof preparePipelineReview>>;
  directory: string;
  projectionFactory: NonNullable<Parameters<typeof preparePipelineReview>[0]["options"]["projectionFactory"]>;
}

const fixtureRoot = fileURLToPath(new URL("../fixtures/pipeline-pivot/", import.meta.url));

async function loadManifest(): Promise<FixtureManifest> {
  return JSON.parse(await readFile(join(fixtureRoot, "manifest.json"), "utf8")) as FixtureManifest;
}

async function sourceContent(source: FixtureSource): Promise<string> {
  return readFile(join(fixtureRoot, source.path), "utf8");
}

function sourceFor(scenario: FixtureScenario, id: string): FixtureSource {
  const source = scenario.sources.find((candidate) => candidate.id === id);
  assert.ok(source, `missing fixture source ${id}`);
  return source;
}

function initialSource(source: FixtureSource): boolean {
  return source.role === "test-output" || source.role.startsWith("captured-");
}

function linesSpan(content: string, start: number, end: number): string {
  const lines = [...sourceLines(content)];
  const first = lines[start - 1];
  const last = lines[Math.min(end, lines.length) - 1];
  assert.ok(first && last);
  return content.slice(first.start, last.next);
}

function lineRange(content: string, lineNumber: number) {
  const line = [...sourceLines(content)][lineNumber - 1];
  assert.ok(line);
  return { start: line.start, end: line.next };
}

function overlaps(left: { start: number; end: number }, right: { start: number; end: number }): boolean {
  return left.start < right.end && right.start < left.end;
}

function canonicalEvaluations(assessment: PipelineAssessment) {
  return [
    ...assessment.body.optimization.noise.cqEvaluations,
    ...assessment.body.optimization.gapEvaluations,
    ...assessment.body.optimization.conflictEvaluations,
  ];
}

function evaluation(assessment: PipelineAssessment, detectorId: string) {
  return canonicalEvaluations(assessment).findLast((candidate) => candidate.detectorId === detectorId);
}

function assertSourceCitations(assessment: PipelineAssessment, intake: IntakeOutput): void {
  const artifacts = new Map(intake.sources.map(({ artifact }) => [artifact.id, artifact]));
  for (const finding of [
    ...assessment.body.optimization.gapFindings,
    ...assessment.body.optimization.conflictFindings,
  ]) {
    for (const citation of finding.citations) {
      const artifact = artifacts.get(citation.artifactId);
      assert.ok(artifact, `finding cited unknown source ${citation.artifactId}`);
      assert.ok(citation.range.utf16.end <= artifact.content.length);
      assert.equal(
        Buffer.byteLength(artifact.content.slice(0, citation.range.utf16.end), "utf8"),
        citation.range.utf8.end,
      );
      assert.equal(
        Buffer.from(artifact.content.slice(citation.range.utf16.start, citation.range.utf16.end), "utf8").byteLength,
        citation.range.utf8.end - citation.range.utf8.start,
      );
    }
  }
}

async function prepareFixture(
  context: TestContext,
  id: string,
  sourceIds?: readonly string[],
  options: {
    exactSourceBlocks?: readonly string[];
    authorizedSourceComparisons?: readonly AuthorizedSourceComparison[];
    reductionOptions?: ReductionOptions;
  } = {},
): Promise<PreparedFixture> {
  const manifest = await loadManifest();
  const scenario = manifest.scenarios.find((candidate) => candidate.id === id);
  assert.ok(scenario, `missing fixture scenario ${id}`);
  const selected = sourceIds === undefined
    ? scenario.sources.filter(({ role }) => role !== "task")
    : scenario.sources.filter(({ id: sourceId }) => sourceIds.includes(sourceId));
  const intake = await ingest({
    request: scenario.task.text,
    sources: selected.map((source) => ({
      kind: "file" as const,
      id: source.id,
      path: join(fixtureRoot, source.path),
    })),
  });
  const directory = await mkdtemp(join(process.cwd(), ".pipeline-examples-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = await FileSystemStore.open(join(directory, "store"));
  const projectionFactory = ({ optimization }: Parameters<NonNullable<
    Parameters<typeof preparePipelineReview>[0]["options"]["projectionFactory"]
  >>[0]) => {
    const text = optimization.noise.preparedContext.context.preparedText;
    return { kind: "manual" as const, policyVersion: "e1-fixture-projection-v1", text, textHash: hashText(text) };
  };
  const review = await preparePipelineReview({
    store,
    intake,
    options: {
      projectionFactory,
      ...(options.exactSourceBlocks === undefined ? {} : { exactSourceBlocks: options.exactSourceBlocks }),
      ...(options.authorizedSourceComparisons === undefined
        ? {}
        : { authorizedSourceComparisons: options.authorizedSourceComparisons }),
      ...(options.reductionOptions === undefined ? {} : { reductionOptions: options.reductionOptions }),
    },
  });
  return { scenario, intake, store, review, directory, projectionFactory };
}

async function allSourceBlocks(scenario: FixtureScenario, sourceIds: readonly string[]): Promise<string[]> {
  return Promise.all(scenario.sources
    .filter(({ id, role }) => role !== "task" && sourceIds.includes(id))
    .map(sourceContent));
}

function assertCommonPipelineOracles(fixture: PreparedFixture): PipelineAssessment {
  const { scenario, intake, review } = fixture;
  assert.ok(review.pipeline);
  const assessment = review.pipeline;
  const body = assessment.body;
  assert.deepEqual(body.optimization.orderedStageOutcomes, [
    "classify",
    "analyze",
    "optimize-noise",
    "optimize-gap",
    "optimize-conflict",
  ]);
  assert.deepEqual(PIPELINE_STAGE_ORDER, [
    "classify",
    "analyze",
    "optimize-noise",
    "optimize-gap",
    "optimize-conflict",
    "protect",
    "verify",
    "legacy-score",
  ]);
  assert.equal(body.protection.status, "not-implemented");
  assert.equal(body.verification.status, "not-implemented");
  assert.equal(body.verification.decision, "not-evaluated");
  assert.equal(body.verification.verificationScore, null);
  assert.equal(body.scoreSource, "legacy-sufficiency-v1");
  assert.ok(review.evidenceCoverage);
  assert.deepEqual(
    review.evidenceCoverage.body.result.parameters.map(({ id }) => id),
    review.evidenceCoverage.body.result.workflow === "ci-failure"
      ? [
        "task_intent",
        "observed_failure",
        "failure_locus",
        "causal_chain",
        "evidence_completeness",
        "evidence_consistency",
        "run_relevance",
        "event_sequence",
      ]
      : [
        "task_intent",
        "observed_failure",
        "failure_locus",
        "causal_chain",
        "evidence_completeness",
        "evidence_consistency",
        "run_relevance",
        "event_sequence",
        "primary_failure_point_resolution",
        "dependency_context_coverage",
      ],
  );
  assert.equal(body.task.hash, hashText(scenario.task.text));
  assert.equal(body.originalAnalysis.task.hash, hashText(scenario.task.text));
  assert.deepEqual(
    body.originalAnalysis.sources,
    intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash })),
  );
  assert.deepEqual(body.classificationEnvelope?.binary.inputBinding.sourceBindings, intake.sources.map(({ artifact }) => ({
    id: artifact.id,
    hash: artifact.hash,
  })));
  assert.equal(body.classificationEnvelope?.binary.inputBinding.taskHash, hashText(scenario.task.text));

  const transformations = new Set(body.optimization.noise.preparedContext.context.transformations.map(({ id }) => id));
  for (const operation of body.optimization.noise.compression.operations) {
    assert.ok(transformations.has(operation.transformationId));
  }
  for (const evaluation of canonicalEvaluations(assessment)) {
    for (const transformationId of evaluation.appliedTransformationIds) {
      assert.ok(transformations.has(transformationId));
    }
  }
  assertSourceCitations(assessment, intake);
  assert.equal(body.projection.textHash, hashText(body.projection.text));
  assert.equal(body.projection.text, body.optimization.noise.preparedContext.context.preparedText);
  assert.ok("pipeline" in review.binding);
  assert.equal(review.binding.pipeline.projection.digest, body.projection.textHash);
  assert.equal(review.binding.pipeline.assessment.digest, assessment.digest);

  const receipt = createPipelineReceiptSummary(review);
  assert.equal(receipt.schemaVersion, 2);
  if (receipt.schemaVersion !== 2) throw new Error("Expected pipeline receipt v2.");
  assert.deepEqual(receipt.pipeline.projection, body.projection);
  const projected = projectPipelineSummary(receipt.pipeline);
  assert.equal(projected.assessment.digest, assessment.digest);
  assert.equal(projected.projection.digest, body.projection.textHash);
  assert.equal(projected.cq.evaluations.length, 8);
  assert.equal(pipelineDiagnostics(assessment).method, "diagnostic-facts-v1");
  assert.equal(pipelineSourceMatches(assessment).method, "cq01-source-matches-v1");
  assert.ok(pipelineMissingFacts(assessment));
  assert.ok(pipelineReductionFacts(assessment).savedBytes >= 0);
  assert.equal(scenario.expected.workflow, body.classificationEnvelope?.binary.label === "ci_failure" ? "ci_failure" : "bug_fix");
  for (const excerpt of scenario.expected.protectedExcerpts ?? []) {
    const content = fixture.intake.sources.find(({ artifact }) => artifact.id === excerpt.sourceId)?.artifact.content;
    assert.ok(content, `protected source ${excerpt.sourceId} was not captured`);
    assert.ok(body.projection.text.includes(linesSpan(content, excerpt.lineStart, excerpt.lineEnd)));
  }
  for (const observation of scenario.expected.gapObservations ?? []) {
    const content = fixture.intake.sources.find(({ artifact }) => artifact.id === observation.sourceId)?.artifact.content;
    assert.ok(content, `gap source ${observation.sourceId} was not captured`);
    const range = lineRange(content, observation.line ?? 1);
    const citedLine = body.originalAnalysis.citations.some((citation) =>
      citation.artifactId === observation.sourceId && overlaps(
        { start: citation.range.utf16.start, end: citation.range.utf16.end },
        range,
      ));
    assert.ok(citedLine || body.originalAnalysis.citations.some((citation) =>
      citation.artifactId === observation.sourceId));
    if (observation.missingDisplayName !== undefined) {
      const evidence = body.originalAnalysis.projection?.evidence.find((span) =>
        span.sourceId === observation.sourceId
          && span.category === "path"
          && content.slice(span.range.utf16.start, span.range.utf16.end) === observation.missingDisplayName);
      assert.ok(evidence);
      if (!fixture.intake.sources.some(({ artifact }) => artifact.name === observation.missingDisplayName)) {
        assert.ok(body.originalAnalysis.projection?.sourceMatches.unmatchedEvidenceIds.includes(evidence.id));
      }
    }
  }
  for (const observation of scenario.expected.conflictObservations ?? []) {
    const content = fixture.intake.sources.find(({ artifact }) => artifact.id === observation.sourceId)?.artifact.content;
    assert.ok(content, `conflict source ${observation.sourceId} was not captured`);
    const range = {
      start: lineRange(content, observation.lineStart).start,
      end: lineRange(content, observation.lineEnd).end,
    };
    const declarations = body.originalAnalysis.projection?.contradictions.declarations ?? [];
    assert.ok(declarations.some((declaration) =>
      declaration.sourceId === observation.sourceId
        && overlaps(
          { start: declaration.citation.range.utf16.start, end: declaration.citation.range.utf16.end },
          range,
        )));
    assert.ok(body.optimization.conflictFindings.some((finding) =>
      finding.citations.some((citation) =>
        citation.artifactId === observation.sourceId
          && overlaps(
            { start: citation.range.utf16.start, end: citation.range.utf16.end },
            range,
          ))));
  }
  return assessment;
}

async function assertLegacyScore(fixture: PreparedFixture, assessment: PipelineAssessment): Promise<void> {
  const direct = scoreSufficiency({
    intent: fixture.intake.intent.intent,
    intentStatus: fixture.intake.intent.status,
    sources: fixture.intake.sources.map(({ artifact }) => ({
      id: artifact.id,
      name: artifact.name,
      content: artifact.content,
    })),
    evidence: assessment.body.optimization.noise.preparedContext.context.evidenceManifest,
    readiness: assessment.body.optimization.noise.preparedContext.context.readiness,
    integrity: "validated",
  });
  const adapted = await scoreWithLegacySufficiency({
    intake: fixture.intake,
    preparedContext: assessment.body.optimization.noise.preparedContext,
  }, { signal: new AbortController().signal });
  assert.deepEqual(adapted, direct);
  assert.deepEqual(assessment.body.legacyScore, direct);
}

test("real composition runs all three independent fixture scenarios", async (context) => {
  const manifest = await loadManifest();
  for (const scenario of manifest.scenarios) {
    const sourceIds = scenario.id === "unit-test-noise"
      ? scenario.sources.filter(({ role }) => role !== "task").map(({ id }) => id)
      : scenario.sources.filter(({ role }) => role.startsWith("captured-") || role === "test-output").map(({ id }) => id);
    const exactSourceBlocks = await allSourceBlocks(scenario, sourceIds);
    const fixture = await prepareFixture(context, scenario.id, sourceIds, {
      exactSourceBlocks,
      ...(scenario.id === "unit-test-noise" ? { reductionOptions: { neighborLines: 0 } } : {}),
    });
    const assessment = assertCommonPipelineOracles(fixture);
    await assertLegacyScore(fixture, assessment);

    if (scenario.id === "unit-test-noise") {
      assert.equal(assessment.body.classificationEnvelope?.binary.label, "bug_fix");
      assert.equal(assessment.body.classificationEnvelope?.routing.kind, "bug-fix");
      assert.ok(assessment.body.optimization.noise.compression.outcome === "reduced");
      const { before, after } = assessment.body.optimization.noise.compression.tokenizer;
      assert.ok((before.count - after.count) / before.count >= 0.4);
      const unreduced = [
        scenario.task.text,
        ...fixture.intake.sources.map(({ artifact }) => artifact.content),
      ].join("\n");
      assert.ok(countTokens(assessment.body.projection.text, utf8EstimateTokenizer).count
        < countTokens(unreduced, utf8EstimateTokenizer).count);
      for (const needle of [
        "total adds positive prices",
        "total handles a single price",
        "Expected: 6",
        "Received: 5",
        "Expected: 4",
        "Received: 3",
        "total.ts:2:3",
        "total.test.ts:8:5",
        "total.test.ts:14:5",
      ]) {
        assert.match(assessment.body.projection.text, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      }
      const matches = pipelineSourceMatches(assessment);
      assert.ok(matches.matches.some(({ sourceIds: ids }) => ids.includes("unit-implementation")));
      assert.ok(matches.matches.some(({ sourceIds: ids }) => ids.includes("unit-test")));
      assert.equal(assessment.body.optimization.gapFindings.length, 0);
    }

    if (scenario.id === "ci-noise-gap") {
      assert.equal(assessment.body.classificationEnvelope?.binary.label, "ci_failure");
      assert.equal(assessment.body.classificationEnvelope?.routing.kind, "ci-failure");
      assert.equal(evaluation(assessment, "CQ-03")?.outcome, "detected");
      assert.equal(evaluation(assessment, "CQ-06")?.outcome, "detected");
      const initialSource = fixture.intake.sources.find(({ artifact }) => artifact.id === "ci-log")?.artifact;
      assert.ok(initialSource);
      const missingAppFinding = assessment.body.optimization.gapFindings.find((finding) =>
        finding.detectorId === "CQ-06"
          && finding.requirementId === "implicated-source"
          && finding.citations.some((citation) =>
            initialSource.content.slice(citation.range.utf16.start, citation.range.utf16.end).includes("app.ts")));
      assert.ok(missingAppFinding);
      for (const needle of [
        "CI run 804, job build, step compile",
        "Run: npm run build",
        "app.ts(41,7)",
        "Output truncated: additional compiler detail was not captured.",
        "Process completed with exit code 1.",
      ]) {
        assert.match(assessment.body.projection.text, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      }
      const evidence = assessment.body.originalAnalysis.projection?.evidence ?? [];
      const missingAppEvidence = evidence.find((span) =>
        span.category === "path"
        && span.sourceId === "ci-log"
        && fixture.intake.sources[0]!.artifact.content.slice(span.range.utf16.start, span.range.utf16.end) === "app.ts");
      assert.ok(missingAppEvidence);
      assert.ok(assessment.body.originalAnalysis.projection?.sourceMatches.unmatchedEvidenceIds.includes(missingAppEvidence.id));
    }

    if (scenario.id === "runtime-gap-conflict") {
      assert.equal(assessment.body.classificationEnvelope?.binary.label, "ci_failure");
      assert.equal(assessment.body.classificationEnvelope?.routing.kind, "ci-failure");
      assert.equal(evaluation(assessment, "CQ-06")?.outcome, "detected");
      assert.equal(evaluation(assessment, "legacy-conflict")?.outcome, "detected");
      const declarations = assessment.body.originalAnalysis.projection?.contradictions.declarations ?? [];
      assert.equal(declarations.length, 2);
      assert.deepEqual(declarations.map(({ outcome }) => outcome), ["success", "failure"]);
      assert.equal(
        assessment.body.optimization.conflictFindings.some(({ factKind }) => factKind === "contradictory-declarations"),
        true,
      );
      for (const needle of [
        "worker.ts:18:9",
        "worker-inner.txt",
        "overall result: passed",
        "overall result: failed",
      ]) {
        assert.match(assessment.body.projection.text, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      }
      assert.equal(assessment.body.protection.input.noise.reducedTextHash, assessment.body.optimization.noise.reducedTextHash);
      assert.equal(assessment.body.verification.input.input.noise.reducedTextHash, assessment.body.optimization.noise.reducedTextHash);
    }
  }
});

test("real omissions are retrievable and restore byte-exactly", async (context) => {
  const manifest = await loadManifest();
  const scenario = manifest.scenarios.find(({ id }) => id === "unit-test-noise");
  assert.ok(scenario);
  const sourceIds = scenario.sources.filter(({ role }) => role !== "task").map(({ id }) => id);
  const fixture = await prepareFixture(context, scenario.id, sourceIds, {
    exactSourceBlocks: await allSourceBlocks(scenario, sourceIds),
    reductionOptions: { neighborLines: 0 },
  });
  const assessment = assertCommonPipelineOracles(fixture);
  await assertExactCoverage(fixture.review.preparation, fixture.store);
  const expected = scenario.expected.omittedRegions?.[0];
  assert.ok(expected);
  const source = await sourceContent(sourceFor(scenario, expected.sourceId));
  const expectedText = linesSpan(source, expected.lineStart, expected.lineEnd);
  const expectedStart = source.indexOf(expectedText);
  assert.notEqual(expectedStart, -1);
  const omission = fixture.review.preparation.document.mappings.find((mapping) =>
    mapping.kind === "omitted"
      && mapping.source.artifactId === expected.sourceId
      && mapping.source.range.utf16.start <= expectedStart
      && mapping.source.range.utf16.end >= expectedStart + expectedText.length,
  );
  assert.ok(omission && omission.kind === "omitted");
  const expectedBytes = Buffer.from(expectedText, "utf8");
  assert.deepEqual(
    await retrieveContent(fixture.store, fixture.review.preparation.caseHandle, { handle: omission.retrievalHandle }),
    expectedBytes,
  );
  const restored = await restoreOmission(
    fixture.store,
    fixture.review.preparation.caseHandle,
    omission.transformationId,
  );
  await assertExactCoverage(restored, fixture.store);
  assert.ok(restored.document.context.preparedText.includes(linesSpan(source, expected.lineStart, expected.lineEnd)));
  assert.equal(assessment.body.optimization.noise.reducedTextHash, assessment.body.projection.textHash);
});

test("CI evidence updates clear source association without repairing a truncated capture", async (context) => {
  const fixture = await prepareFixture(context, "ci-noise-gap", ["ci-log"]);
  const initial = assertCommonPipelineOracles(fixture);
  assert.equal(evaluation(initial, "CQ-03")?.outcome, "detected");
  const oldBinding = fixture.review.binding;
  const app = sourceFor(fixture.scenario, "ci-app");
  const withApp = await addEvidenceReview(
    fixture.store,
    oldBinding.anchorCaseHandle,
    oldBinding,
    { id: app.id, name: app.displayName, content: await sourceContent(app) },
    { projectionFactory: fixture.projectionFactory },
  );
  assert.notDeepEqual(withApp.binding, oldBinding);
  assert.ok(withApp.pipeline);
  assert.equal(evaluation(withApp.pipeline, "CQ-03")?.outcome, "detected");
  assert.equal(evaluation(withApp.pipeline, "CQ-06")?.outcome, "not-detected");
  assert.equal(
    withApp.pipeline.body.optimization.gapFindings.some((finding) =>
      finding.detectorId === "CQ-06" && finding.requirementId === "implicated-source"),
    false,
  );
  assert.ok(pipelineSourceMatches(withApp.pipeline).matches.some(({ sourceIds }) => sourceIds.includes("ci-app")));
  await assert.rejects(
    () => loadReview(fixture.store, oldBinding.anchorCaseHandle, oldBinding),
    /changed|stale/i,
  );

  const complete = sourceFor(fixture.scenario, "ci-complete-log");
  const repaired = await addEvidenceReview(
    fixture.store,
    withApp.binding.anchorCaseHandle,
    withApp.binding,
    { id: complete.id, name: complete.displayName, content: await sourceContent(complete) },
    { projectionFactory: fixture.projectionFactory },
  );
  assert.ok(repaired.pipeline);
  assert.equal(evaluation(repaired.pipeline, "CQ-03")?.outcome, "detected");
  const completeSource = repaired.pipeline.body.originalAnalysis.projection?.completeness.sources
    .find(({ sourceId }) => sourceId === "ci-complete-log");
  assert.equal(completeSource?.status, "complete");
});

test("runtime conflict and control preparations preserve deterministic association rules", async (context) => {
  const main = await prepareFixture(context, "runtime-gap-conflict", ["runtime-log"]);
  const assessment = assertCommonPipelineOracles(main);
  assert.equal(evaluation(assessment, "legacy-conflict")?.outcome, "detected");
  assert.equal(evaluation(assessment, "CQ-07")?.outcome, "insufficient-evidence");
  const pathEvidence = assessment.body.originalAnalysis.projection?.evidence
    .filter(({ category }) => category === "path") ?? [];
  assert.ok(pathEvidence.some(({ sourceId, range }) =>
    sourceId === "runtime-log" && main.intake.sources[0]!.artifact.content.slice(
      range.utf16.start,
      range.utf16.end,
    ) === "worker-inner.txt"));

  const resolved = await prepareFixture(context, "runtime-gap-conflict", ["runtime-resolved", "runtime-inner"], {
    exactSourceBlocks: await allSourceBlocks(main.scenario, ["runtime-resolved", "runtime-inner"]),
  });
  assert.ok(resolved.review.pipeline);
  assert.equal(evaluation(resolved.review.pipeline, "legacy-conflict")?.outcome, "not-detected");
  assert.equal(evaluation(resolved.review.pipeline, "CQ-06")?.outcome, "not-detected");
  assert.equal(resolved.review.pipeline.body.optimization.gapFindings.length, 0);

  const different = await mkdtemp(join(process.cwd(), ".pipeline-runs-"));
  context.after(() => rm(different, { recursive: true, force: true }));
  const differentStore = await FileSystemStore.open(join(different, "store"));
  const differentIntake = await ingest({
    request: main.scenario.task.text,
    sources: [{
      kind: "text",
      id: "different-runs",
      content: "run_id=worker-a\noverall result: passed\nrun_id=worker-b\noverall result: failed\n",
    }],
  });
  const differentReview = await preparePipelineReview({
    store: differentStore,
    intake: differentIntake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return { kind: "manual", policyVersion: "e1-fixture-projection-v1", text, textHash: hashText(text) };
      },
    },
  });
  assert.ok(differentReview.pipeline);
  assert.equal(evaluation(differentReview.pipeline, "legacy-conflict")?.outcome, "insufficient-evidence");
  assert.equal(differentReview.pipeline.body.optimization.conflictFindings.length, 0);
});

test("CQ-07 only evaluates an explicitly authorized source comparison", async (context) => {
  const base = await prepareFixture(context, "ci-noise-gap", ["ci-log"]);
  const capturedHash = base.intake.sources[0]!.artifact.hash;
  const comparison: AuthorizedSourceComparison = {
    captured: { sourceId: "ci-log", hash: capturedHash },
    current: { sourceId: "current-ci-log", hash: hashText("current source bytes") },
    capturedFacts: { revision: "capture-804", environment: { provider: "fixture" } },
    currentFacts: { revision: "current-805", environment: { provider: "fixture" } },
    status: "mismatch",
  };
  const checked = await prepareFixture(context, "ci-noise-gap", ["ci-log"], {
    authorizedSourceComparisons: [comparison],
  });
  assert.ok(checked.review.pipeline);
  assert.equal(evaluation(checked.review.pipeline, "CQ-07")?.outcome, "detected");
  assert.equal(checked.review.pipeline.body.optimization.conflictFindings[0]?.factKind, "source-freshness-mismatch");
  assert.equal(checked.review.pipeline.body.optimization.noise.reducedTextHash, checked.review.pipeline.body.protection.input.noise.reducedTextHash);
  assert.equal(evaluation(base.review.pipeline!, "CQ-07")?.outcome, "insufficient-evidence");
});

test("fixture preparation remains offline and does not invoke a model or network adapter", async (context) => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    throw new Error("network access is not allowed during E1 preparation");
  }) as typeof fetch;
  try {
    const fixture = await prepareFixture(context, "runtime-gap-conflict", ["runtime-log"]);
    assert.ok(fixture.review.pipeline);
    assert.equal(fixture.review.pipeline.body.protection.status, "not-implemented");
    assert.equal(fixture.review.pipeline.body.verification.status, "not-implemented");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 0);
});

test("automatic-paste transport sends only the current displayed projection", async (context) => {
  const manifest = await loadManifest();
  const directory = await temporaryDirectory(context);
  for (const scenario of manifest.scenarios) {
    const initial = scenario.sources.filter((source) => source.role !== "task" && initialSource(source));
    const initialContents = await Promise.all(initial.map(sourceContent));
    const capture = {
      request: scenario.task.text,
      sources: initial.map((source, index) => ({
        id: source.id,
        name: source.displayName,
        content: initialContents[index]!,
      })),
    };
    const paste = [scenario.task.text, ...initialContents].join("\n");
    const workflow = createAutomaticPasteWorkflow(join(directory, scenario.id));
    const first = await workflow.handlePrompt(paste, capture);
    assert.equal(first.kind, "review");
    const before = await workflow.current();
    assert.ok(before && before.stage === "awaiting-decision");
    assert.equal(before.schemaVersion, 2);
    assert.ok(before.pipeline);
    const staleRequest = { binding: before.binding, projectionDigest: before.pipeline.projectionDigest };

    for (const source of scenario.sources.filter((candidate) =>
      candidate.role !== "task" && !initialSource(candidate) && candidate.role !== "resolved-control")) {
      await workflow.addEvidence(await sourceContent(source), source.displayName, source.id);
    }
    const current = await workflow.current();
    assert.ok(current && current.stage === "awaiting-decision");
    assert.ok(current.schemaVersion === 2 && current.pipeline);
    assert.notDeepEqual(current.binding, staleRequest.binding);
    let staleSends = 0;
    await assert.rejects(
      () => workflow.continueWithPreparedContext(staleRequest, async () => { staleSends += 1; }),
      /changed|stale|projection/i,
    );
    assert.equal(staleSends, 0);

    const prompts: string[] = [];
    const continuation = workflow.continueWithPreparedContext({
      binding: current.binding,
      projectionDigest: current.pipeline.projectionDigest,
    }, async (prompt) => { prompts.push(prompt); });
    if (current.summary.decision === "proceed") {
      await continuation;
      assert.deepEqual(prompts, [current.summary.suggestedPrompt]);
    } else {
      await assert.rejects(() => continuation, /Evidence Coverage is insufficient|invalid/);
      assert.deepEqual(prompts, []);
    }

    const cancelled = createAutomaticPasteWorkflow(join(directory, `${scenario.id}-cancelled`));
    await cancelled.handlePrompt(paste, capture);
    const cancelledState = await cancelled.cancel();
    assert.equal(cancelledState.stage, "cancelled");
    let cancelledSends = 0;
    await assert.rejects(
      () => cancelled.continueWithPreparedContext({
        binding: cancelledState.binding,
        projectionDigest: cancelledState.schemaVersion === 2 && cancelledState.pipeline
          ? cancelledState.pipeline.projectionDigest
          : hashText("cancelled"),
      }, async () => { cancelledSends += 1; }),
      /awaiting a Go ahead/i,
    );
    assert.equal(cancelledSends, 0);
  }
});
