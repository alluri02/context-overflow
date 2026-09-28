import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import {
  AuditError, AuditEventSchema, AuditEvidenceCoverageSchema, AuditManifestSchema, aggregateAudit,
  auditSessionDetail, createPreparationSnapshot, parseAuditStream, projectContextAssessment,
  projectEvidenceCoverage, projectModelSelectionResult, readAuditDirectory,
} from "@context-overflow/observability";
import type { AuditEvent, AuditEventType, EventOf } from "@context-overflow/observability";
import { ContextAssessmentSchema, countTokens, hashText, utf8EstimateTokenizer } from "@context-overflow/core";
import { ingest } from "@context-overflow/intake";
import { ModelSelectionResultSchema } from "@context-overflow/model-selection";
import {
  createDemoAuditSessions, createWorkedExampleAudit, syntheticDataset, writeDemoAudit,
} from "@context-overflow/observability/demo";
import type { SyntheticAuditSession } from "@context-overflow/observability/demo";
import { preparePipelineReview } from "../apps/plugin/dist/pipeline-composition.js";
import { MemoryReviewStore } from "./review-helpers.ts";

async function directory(context: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "context-audit-"));
  context.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function findEvent<T extends AuditEventType>(session: SyntheticAuditSession, type: T): EventOf<T> {
  const event = session.events.find((candidate): candidate is EventOf<T> => candidate.eventType === type);
  assert.ok(event);
  return event;
}

function streamPath(root: string, session: SyntheticAuditSession): string {
  return join(root, "sessions", `${session.manifest.auditSessionId}.session`, "events", `${session.producerId}.jsonl`);
}

function stream(events: readonly AuditEvent[]): string {
  return `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
}

test("audit contracts keep metadata bounded, forbid content bags, and enforce honest evidence and decision values", () => {
  const fixture = createWorkedExampleAudit();
  assert.ok(AuditManifestSchema.safeParse(fixture.manifest).success);
  for (const event of fixture.events) assert.ok(AuditEventSchema.safeParse(event).success);
  const event = findEvent(fixture, "suggestion.decided");
  for (const key of ["prompt", "response", "metadata", "user", "path"]) {
    assert.equal(AuditEventSchema.safeParse({ ...event, [key]: "PRIVATE_SENTINEL" }).success, false);
  }
  assert.equal(AuditEventSchema.safeParse({ ...event, payload: { ...event.payload, text: "PRIVATE_SENTINEL" } }).success, false);
  assert.equal(AuditEventSchema.safeParse({ ...event, payload: { ...event.payload, acceptanceKind: null } }).success, false);
  const preparation = structuredClone(findEvent(fixture, "preparation.completed"));
  assert.equal(AuditEventSchema.safeParse({
    ...preparation,
    payload: {
      ...preparation.payload,
      snapshot: {
        ...preparation.payload.snapshot,
        contextAssessment: { ...preparation.payload.snapshot.contextAssessment, reason: "x".repeat(257) },
      },
    },
  }).success, false);
  preparation.payload.snapshot.contextAssessment.tokens.reduced -= 1;
  assert.equal(AuditEventSchema.safeParse(preparation).success, false);
  const completed = findEvent(fixture, "preparation.completed");
  const wrongDuration = { ...completed, payload: { ...completed.payload, duration: { milliseconds: null, unavailableReason: null } } };
  assert.equal(AuditEventSchema.safeParse(wrongDuration).success, false);
});

test("a validated plugin review projects its exact ContextAssessment into telemetry", async () => {
  const store = new MemoryReviewStore();
  const intake = await ingest({
    request: "Fix the failing total calculation.",
    sources: [{
      kind: "text",
      id: "test-output",
      content: [
        "FAIL total.test.ts",
        "Expected: 4",
        "Received: 3",
        "at total (total.ts:7:3)",
      ].join("\n"),
    }],
  });
  const review = await preparePipelineReview({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return { kind: "manual", policyVersion: "projection-v1", text, textHash: hashText(text) };
      },
    },
  });
  const snapshot = createPreparationSnapshot({
    review,
    preparationId: "abc00017-0000-4000-8000-000000000000",
    revision: 1,
    previousPreparationId: null,
    trigger: "initial",
  });
  assert.ok(review.pipeline?.body.contextAssessment);
  assert.deepEqual(snapshot.contextAssessment, projectContextAssessment(review.pipeline.body.contextAssessment));
  assert.equal(snapshot.pipeline.assessmentDigest, review.pipeline.digest);
  assert.equal(snapshot.pipeline.projectionDigest, review.pipeline.body.projection.textHash);
  assert.equal(snapshot.contextAssessment.signals.length, 7);
  assert.ok(snapshot.contextAssessment.reason.length > 0);
  assert.equal(typeof snapshot.contextAssessment.reasonTruncated, "boolean");
  assert.ok(snapshot.contextAssessment.signals.every((signal) =>
    signal.hit === (signal.outcome === "detected")));
  assert.ok(snapshot.contextAssessment.missingOrIncompleteEvidence.every((finding) =>
    finding.description.length > 0
    && finding.suggestedNextEvidence.length > 0
    && typeof finding.detailsTruncated === "boolean"));
});

test("a validated plugin review records the exact Evidence Coverage report bound to its review", async () => {
  const store = new MemoryReviewStore();
  const intake = await ingest({
    request: "Fix the failing total calculation.",
    sources: [{
      kind: "text",
      id: "test-output",
      content: [
        "FAIL total.test.ts",
        "Expected: 4",
        "Received: 3",
        "at total (total.ts:7:3)",
      ].join("\n"),
    }],
  });
  const review = await preparePipelineReview({
    store,
    intake,
    options: {
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return { kind: "manual", policyVersion: "projection-v1", text, textHash: hashText(text) };
      },
    },
  });
  const snapshot = createPreparationSnapshot({
    review,
    preparationId: "abc00019-0000-4000-8000-000000000000",
    revision: 1,
    previousPreparationId: null,
    trigger: "initial",
  });
  assert.ok(review.evidenceCoverage);
  const report = review.evidenceCoverage.body.result;
  const coverage = snapshot.evidenceCoverage;
  assert.ok(coverage);
  assert.deepEqual(coverage, projectEvidenceCoverage(review.evidenceCoverage));
  assert.equal(coverage.coverage, report.coverage);
  assert.equal(coverage.verdict, report.verdict);
  assert.equal(coverage.action, report.action);
  assert.equal(coverage.workflow, report.workflow);
  assert.equal(coverage.reportDigest, report.reportDigest);
  assert.deepEqual(coverage.parameters.map(({ id }) => id), report.parameters.map(({ id }) => id));
  assert.deepEqual(coverage.failedGateIds, report.failedGates.map(({ id }) => id));
  // The findings and next actions quote the user's own evidence and stay out of the audit.
  const recorded = JSON.stringify(coverage);
  for (const parameter of report.parameters) assert.ok(!recorded.includes(parameter.finding));
  assert.equal(AuditEvidenceCoverageSchema.safeParse({ ...coverage, verdict: "sufficient" }).success, false);
  assert.equal(AuditEvidenceCoverageSchema.safeParse({ ...coverage, action: "proceed" }).success, false);
  assert.equal(AuditEvidenceCoverageSchema.safeParse({
    ...coverage,
    parameters: coverage.parameters.map((parameter) => ({ ...parameter, finding: "PRIVATE_SENTINEL" })),
  }).success, false);
  // A bound sidecar identity without its exact record is never projected as "no coverage".
  const { evidenceCoverage: _sidecar, ...withoutCoverage } = review;
  assert.throws(() => createPreparationSnapshot({
    review: withoutCoverage,
    preparationId: "abc00019-0000-4000-8000-000000000000",
    revision: 1,
    previousPreparationId: null,
    trigger: "initial",
  }), AuditError);
});

test("Evidence Coverage cannot report a passing gate, a failed mandatory gate with a passing verdict, or an unscored valid report", () => {
  const fixture = createWorkedExampleAudit();
  const prepared = findEvent(fixture, "preparation.completed");
  const coverage = prepared.payload.snapshot.evidenceCoverage;
  assert.ok(coverage);
  assert.equal(AuditEvidenceCoverageSchema.safeParse({ ...coverage, coverage: null }).success, false);
  assert.equal(AuditEvidenceCoverageSchema.safeParse({ ...coverage, status: "invalid" }).success, false);
  assert.equal(AuditEvidenceCoverageSchema.safeParse({
    ...coverage, failedGateIds: ["critical-evidence-complete"], verdict: "sufficient", action: "proceed", proposedExitCode: 0,
  }).success, false);
  assert.equal(AuditEvidenceCoverageSchema.safeParse({
    ...coverage,
    evidenceSet: { ...coverage.evidenceSet, evaluatedOccurrenceCount: coverage.evidenceSet.totalOccurrenceCount + 1 },
  }).success, false);
  assert.equal(AuditEvidenceCoverageSchema.safeParse({
    ...coverage, gate: { ...coverage.gate, decision: "gather-more-evidence", enforcement: "blocking", exitCode: 2 },
  }).success, false);
  const gate = findEvent(fixture, "gate.evaluated");
  assert.ok(gate.payload.evidenceCoverage);
  assert.equal(AuditEventSchema.safeParse({
    ...gate,
    payload: {
      ...gate.payload,
      effectivePermission: "allow",
      authorizationKind: "automatic-go-ahead",
      reasonCodes: [],
      evidenceCoverage: { ...gate.payload.evidenceCoverage, coverage: 41, verdict: "insufficient", action: "block" },
    },
  }).success, false);
  assert.equal(AuditEventSchema.safeParse({
    ...gate,
    payload: {
      ...gate.payload,
      effectivePermission: "caution",
      authorizationKind: "automatic-go-ahead",
      reasonCodes: ["awaiting-decision"],
      evidenceCoverage: { ...gate.payload.evidenceCoverage, coverage: 71, verdict: "partial", action: "caution" },
    },
  }).success, false);
});

test("recordings made before Evidence Coverage stay readable and are counted as unscored, not as zero", () => {
  const fixture = createWorkedExampleAudit();
  const legacy = fixture.events.map((event) => {
    if (event.eventType === "preparation.completed") {
      const { evidenceCoverage: _coverage, ...snapshot } = event.payload.snapshot;
      return { ...event, payload: { ...event.payload, snapshot } };
    }
    if (event.eventType === "gate.evaluated") {
      const { evidenceCoverage: _fact, ...payload } = event.payload;
      return { ...event, payload };
    }
    return event;
  });
  const parsed = legacy.map((event) => AuditEventSchema.parse(event));
  assert.ok(parsed.every((event) => event.eventType !== "preparation.completed"
    || event.payload.snapshot.evidenceCoverage === null));
  const report = aggregateAudit({
    sessions: [{
      id: fixture.manifest.auditSessionId,
      manifest: fixture.manifest,
      events: parsed,
      issues: [],
      totalRecords: parsed.length,
      validRecords: parsed.length,
      duplicateEvents: 0,
      excludedWorkflowIds: [],
      excludeAllWorkflows: false,
    }],
    issues: [],
    observedAt: new Date(Date.parse(fixture.manifest.startedAt) + 86_400_000).toISOString(),
  }, { mode: "simulated-test" });
  assert.equal(report.evidenceCoverage.assessments, 0);
  assert.equal(report.evidenceCoverage.scored, 0);
  assert.equal(report.evidenceCoverage.averageCoverage, null);
  assert.ok(report.evidenceCoverage.unscored > 0);
  assert.equal(report.evidenceCoverage.gates.explained, 0);
  assert.ok(report.evidenceCoverage.gates.evaluated > 0);
  assert.equal(report.quality.issues.length, 0);
});

test("Evidence Coverage metrics report verdicts, parameter gaps and score movement without inventing values", () => {
  const dataset = syntheticDataset(createDemoAuditSessions());
  const report = aggregateAudit(dataset, { mode: "simulated-test" });
  const coverage = report.evidenceCoverage;
  assert.ok(coverage.assessments > 0);
  assert.equal(coverage.assessments, report.metrics.assessments);
  assert.equal(
    coverage.verdicts.sufficient + coverage.verdicts.partial + coverage.verdicts.insufficient + coverage.verdicts.invalid,
    coverage.assessments,
  );
  assert.equal(
    coverage.actions.proceed + coverage.actions.caution + coverage.actions.block,
    coverage.assessments,
  );
  assert.equal(coverage.workflows.reduce((sum, row) => sum + row.count, 0), coverage.assessments);
  assert.equal(
    coverage.improvedWorkflows + coverage.unchangedWorkflows + coverage.regressedWorkflows,
    report.metrics.workflows,
  );
  assert.ok(coverage.averageCoverage !== null && coverage.averageCoverage >= 0 && coverage.averageCoverage <= 100);
  assert.ok(coverage.improvedWorkflows > 0, "adding evidence must be observable as a coverage gain");
  assert.ok(coverage.parameters.length > 0);
  assert.ok(coverage.parameters.every((row) =>
    row.satisfied + row.partial + row.absent + row.conflicting + row.notApplicable === row.assessments));
  assert.equal(coverage.gates.allow + coverage.gates.caution + coverage.gates.deny, coverage.gates.evaluated);
  assert.equal(coverage.gates.explained, coverage.gates.evaluated);
  const detail = auditSessionDetail(dataset, dataset.sessions[0]?.id ?? "");
  const scored = detail.preparations.find((preparation) => preparation.evidenceCoverage !== null);
  assert.ok(scored?.evidenceCoverage);
  assert.equal(detail.session.latestEvidenceCoverage?.verdict, detail.preparations.at(-1)?.evidenceCoverage?.verdict);
  const timeline = detail.timeline.events.find((event) => event.type === "preparation.completed");
  assert.ok(timeline?.details.some((item) => item.label === "Evidence Coverage" && item.value !== "Not recorded"));
});

test("missing evidence descriptions and next steps survive the bounded telemetry projection", () => {
  const assessment = ContextAssessmentSchema.parse({
    schemaVersion: 1,
    classification: "bug_fix",
    intentConfidence: 0.94,
    reason: "The task requests a durable change.",
    tokens: { original: 1_157, final: 241, reduced: 916, reducedPercent: 79 },
    signals: ["CQ-01", "CQ-02", "CQ-03", "CQ-04", "CQ-05", "CQ-06", "CQ-07"]
      .map((id) => ({ id, hit: id === "CQ-02" || id === "CQ-04" || id === "CQ-06" })),
    missingOrIncompleteEvidence: [{
      findingId: "missing-total-source",
      detectorId: "CQ-06",
      requirement: "implicated-source",
      status: "absent",
      description: "Missing evidence for implicated-source.",
      suggestedNextEvidence: ["Provide total.ts."],
    }],
  });

  test("model-selection telemetry keeps decisions useful while bounding roster and reason detail", () => {
    const result = ModelSelectionResultSchema.parse({
      schemaVersion: 1,
      method: "post-context-model-selection-v1",
      promptOrigin: "suggested",
      binding: {
        promptDigest: hashText("prepared prompt"),
        reviewGeneration: "abc00020-0000-4000-8000-000000000000",
        reviewRevision: 2,
      },
      status: "ready",
      action: "recommend-model",
      currentModelId: "current-model",
      recommendedModelId: "recommended-model",
      eligibleModelIds: ["recommended-model", ...Array.from({ length: 39 }, (_, index) => `eligible-${index}`)],
      reasons: Array.from({ length: 6 }, (_, index) => `Reason ${index}: ${"x".repeat(300)}`),
      inputTokens: countTokens("prepared prompt", utf8EstimateTokenizer),
      automaticRouting: false,
    });
    const projected = projectModelSelectionResult(result);
    assert.equal(projected.eligibleModelCount, 40);
    assert.equal(projected.eligibleModelIds.length, 32);
    assert.equal(projected.eligibleModelsTruncated, true);
    assert.equal(projected.reasons.length, 4);
    assert.ok(projected.reasons.every((reason) => reason.length <= 256));
    assert.equal(projected.detailsTruncated, true);
    assert.equal(Object.hasOwn(projected, "prompt"), false);
  });
  const projected = projectContextAssessment(assessment);
  assert.deepEqual(projected.missingOrIncompleteEvidence, [{
    findingId: "missing-total-source",
    detectorId: "CQ-06",
    requirement: "implicated-source",
    status: "absent",
    description: "Missing evidence for implicated-source.",
    suggestedNextEvidence: ["Provide total.ts."],
    detailsTruncated: false,
  }]);
});

test("the agreed worked example counts distinct offers and accepted preparations, not retries or average percentages", () => {
  const fixture = createWorkedExampleAudit();
  const report = aggregateAudit(syntheticDataset([fixture]), { mode: "simulated-test" });
  assert.equal(report.metrics.suggestions, 5);
  assert.equal(report.metrics.acceptances, 3);
  assert.equal(report.metrics.acceptedContexts, 2);
  assert.equal(report.metrics.reducedTokens, 13_600);
  assert.equal(report.metrics.acceptanceRate, 60);
  assert.equal(report.metrics.reductionPercent, 13_600 / 18_000 * 100);
  assert.equal(report.metrics.submitted, 2);
  assert.equal(report.metrics.failedSubmissions, 1);
  assert.equal(report.metrics.invalidated, 1);
  assert.equal(report.metrics.cancelled, 1);
  assert.equal(report.metrics.excludedWorkflows, 0);
  assert.equal(report.metrics.assessments, 4);
  assert.equal(report.assessment.workflows, 3);
  assert.equal(report.assessment.signals.find((signal) => signal.id === "CQ-04")?.hits, 3);
  assert.ok(report.assessment.missingEvidence.some((row) => row.requirement === "implicated-source"));
  assert.ok(!report.assessment.missingEvidence.some((row) => row.requirement === "causal-chain"));
  assert.ok(report.modelSelection.assessments > 0);
  assert.ok(report.modelSelection.ready + report.modelSelection.unavailable === report.modelSelection.assessments);
  assert.deepEqual(report.quality.issues, []);
  const detail = auditSessionDetail(syntheticDataset([fixture]), fixture.manifest.auditSessionId, { limit: 5 });
  assert.equal(detail.preparations.filter((preparation) => preparation.contributesToSavings).length, 2);
  assert.ok(detail.modelSelections.length > 0);
  assert.equal(detail.timeline.events.length, 5);
  assert.equal(detail.timeline.nextOffset, 5);
});

test("simulated data is excluded by default and filters select consistent whole-session cohorts", () => {
  const sessions = createDemoAuditSessions();
  const dataset = syntheticDataset(sessions);
  const defaultView = aggregateAudit(dataset);
  assert.equal(defaultView.metrics.sessions, 0);
  assert.equal(defaultView.metrics.acceptanceRate, null);
  assert.equal(defaultView.quality.status, "empty");
  const simulated = aggregateAudit(dataset, { mode: "simulated-test" });
  assert.equal(simulated.metrics.sessions, 15);
  assert.equal(simulated.metrics.excludedWorkflows, 0);
  assert.equal(simulated.metrics.unknownSubmissions, 1);
  assert.equal(simulated.trend.reduce((sum, day) => sum + day.reducedTokens, 0), simulated.metrics.reducedTokens);
  const first = sessions[0];
  assert.ok(first);
  first.manifest.runMode = "interactive";
  const mixed = syntheticDataset(sessions);
  assert.equal(aggregateAudit(mixed).metrics.sessions, 1);
  assert.equal(aggregateAudit(mixed, { mode: "all" }).metrics.sessions, 15);
  const recent = aggregateAudit(mixed, { mode: "all", from: "2026-09-16", to: "2026-09-16" });
  assert.ok(recent.metrics.sessions > 0 && recent.metrics.sessions < 15);
  assert.ok(recent.sessions.every((session) => session.startedAt.startsWith("2026-09-16")));
  const timed = aggregateAudit(mixed, {
    mode: "all", from: "2026-09-16", fromTime: "08:30", to: "2026-09-16", toTime: "09:30",
  });
  assert.ok(timed.metrics.sessions > 0);
  assert.ok(timed.sessions.every((session) =>
    Date.parse(session.startedAt) >= Date.parse("2026-09-16T08:30:00.000Z")
    && Date.parse(session.startedAt) <= Date.parse("2026-09-16T09:30:59.999Z")));
  assert.deepEqual(timed.filters, {
    mode: "all", from: "2026-09-16", to: "2026-09-16", fromTime: "08:30", toTime: "09:30",
  });
  assert.throws(() => aggregateAudit(mixed, { from: "2026-02-31" }), AuditError);
  assert.throws(() => aggregateAudit(mixed, { from: "2026-09-17", to: "2026-09-01" }), AuditError);
  assert.throws(() => aggregateAudit(mixed, { fromTime: "08:30" }), AuditError);
  assert.throws(() => aggregateAudit(mixed, { from: "2026-09-16", fromTime: "25:00" }), AuditError);
  assert.throws(() => aggregateAudit(mixed, {
    from: "2026-09-16", fromTime: "10:00", to: "2026-09-16", toTime: "09:00",
  }), AuditError);
});

test("a cutoff before acceptance leaves a pending offer, known zero savings, and an N/A reduction percentage", () => {
  const fixture = createWorkedExampleAudit();
  const presented = findEvent(fixture, "suggestion.presented");
  const report = aggregateAudit(syntheticDataset([fixture]), { mode: "simulated-test", asOf: presented.recordedAt });
  assert.equal(report.metrics.suggestions, 1);
  assert.equal(report.metrics.pending, 1);
  assert.equal(report.metrics.acceptances, 0);
  assert.equal(report.metrics.reducedTokens, 0);
  assert.equal(report.metrics.acceptanceRate, 0);
  assert.equal(report.metrics.reductionPercent, null);
});

test("unmatched decisions and changed reviewed bindings exclude affected workflows instead of inflating acceptance", () => {
  const fixture = createWorkedExampleAudit();
  const decision = findEvent(fixture, "suggestion.decided");
  decision.payload.reviewedBinding.revision += 1;
  const report = aggregateAudit(syntheticDataset([fixture]), { mode: "simulated-test" });
  assert.equal(report.metrics.excludedWorkflows, 1);
  assert.equal(report.metrics.acceptances, 2);
  assert.equal(report.metrics.reducedTokens, 5_600);
  assert.ok(report.quality.issues.some((issue) => issue.code === "unbound-decision"));
  assert.equal(report.quality.status, "partial");
});

test("a presented offer must bind to the exact pipeline assessment identity", () => {
  const fixture = createWorkedExampleAudit();
  const presentation = findEvent(fixture, "suggestion.presented");
  presentation.payload.reviewedBinding.pipeline.assessment.digest = hashText("different-assessment");
  const report = aggregateAudit(syntheticDataset([fixture]), { mode: "simulated-test" });
  assert.equal(report.metrics.excludedWorkflows, 1);
  assert.ok(report.quality.issues.some((issue) => issue.code === "unbound-presentation"));
});

test("a submission cannot switch the assessment or projection authorized by the accepted offer", () => {
  const fixture = createWorkedExampleAudit();
  const submission = findEvent(fixture, "submission.started");
  submission.payload.authorizedBinding.pipeline.assessment.digest = hashText("different-submission-assessment");
  submission.payload.authorizedBinding.pipeline.projection.digest = hashText("different-submission-projection");
  const report = aggregateAudit(syntheticDataset([fixture]), { mode: "simulated-test" });
  assert.equal(report.metrics.excludedWorkflows, 1);
  assert.ok(report.quality.issues.some((issue) => issue.code === "unbound-submission"));
});

test("a model-selection decision must reference assessed advice for the same preparation", () => {
  const fixture = createWorkedExampleAudit();
  const decision = findEvent(fixture, "model-selection.decided");
  decision.payload.preparationId = "abc00019-0000-4000-8000-000000000000";
  const report = aggregateAudit(syntheticDataset([fixture]), { mode: "simulated-test" });
  assert.equal(report.metrics.excludedWorkflows, 1);
  assert.ok(report.quality.issues.some((issue) => issue.code === "unbound-model-decision"));
});

test("unbound model advice is caught even when no offer was ever presented", () => {
  const fixture = createWorkedExampleAudit();
  fixture.events = fixture.events.filter((event) => event.eventType !== "suggestion.presented"
    && event.eventType !== "suggestion.decided" && event.eventType !== "suggestion.invalidated"
    && event.eventType !== "submission.started" && event.eventType !== "submission.finished");
  const assessed = findEvent(fixture, "model-selection.assessed");
  assessed.payload.preparationId = "abc00019-0000-4000-8000-000000000000";
  const report = aggregateAudit(syntheticDataset([fixture]), { mode: "simulated-test" });
  assert.equal(report.metrics.suggestions, 0);
  assert.ok(report.quality.issues.some((issue) => issue.code === "unbound-model-selection"));
  assert.ok(report.metrics.excludedWorkflows > 0);
});

test("a later invalidation does not erase an acceptance or count that offer twice in the adoption breakdown", () => {
  const fixture = createWorkedExampleAudit();
  const accepted = findEvent(fixture, "suggestion.decided");
  fixture.events.splice(-2);
  const prior = fixture.events.at(-1);
  assert.ok(prior);
  fixture.events.push(AuditEventSchema.parse({
    ...prior,
    eventId: "abc00001-0000-4000-8000-000000000000",
    sequence: prior.sequence + 1,
    eventType: "suggestion.invalidated",
    workflowId: accepted.workflowId,
    payload: { suggestionId: accepted.payload.suggestionId, reason: "revoked" },
    occurredAt: "2026-09-16T09:00:00.000Z", recordedAt: "2026-09-16T09:00:00.000Z",
    causedByEventId: accepted.eventId,
  }));
  const report = aggregateAudit(syntheticDataset([fixture]), { mode: "simulated-test" });
  assert.equal(report.metrics.acceptances, 3);
  assert.equal(report.metrics.invalidated, 1);
  // The human choice is still recorded, but a revoked context is no longer claimed as a saving.
  assert.equal(report.metrics.acceptedContexts, 1);
  assert.equal(report.metrics.reducedTokens, 5_600);
  assert.equal(report.metrics.acceptances + report.metrics.rejected + report.metrics.cancelled + report.metrics.invalidated + report.metrics.pending, report.metrics.suggestions);
  const detail = auditSessionDetail(syntheticDataset([fixture]), fixture.manifest.auditSessionId);
  assert.equal(detail.offers.find((offer) => offer.id === accepted.payload.suggestionId)?.valid, false);
});

test("JSONL reader tolerates an unfinished final record but rejects malformed middle records and sequence gaps", () => {
  const fixture = createWorkedExampleAudit();
  const open = fixture.events.slice(0, -2);
  const partial = parseAuditStream(`${stream(open)}{"schemaVersion":`, fixture.manifest.auditSessionId, fixture.producerId);
  assert.equal(partial.events.length, open.length);
  assert.ok(partial.issues.some((issue) => issue.code === "truncated-tail"));
  const malformed = parseAuditStream(`${JSON.stringify(fixture.events[0])}\nPRIVATE_SENTINEL\n${stream(fixture.events.slice(1))}`, fixture.manifest.auditSessionId, fixture.producerId);
  assert.equal(malformed.events.length, 0);
  assert.ok(!JSON.stringify(malformed.issues).includes("PRIVATE_SENTINEL"));
  const skipped = parseAuditStream(stream(fixture.events.filter((_, index) => index !== 3)), fixture.manifest.auditSessionId, fixture.producerId);
  assert.equal(skipped.events.length, 0);
  assert.ok(skipped.issues.some((issue) => issue.code === "sequence-gap"));
});

test("real fixture files, rereads and cross-stream persistence retries preserve exact metric totals", async (context) => {
  const root = await directory(context);
  const fixture = createWorkedExampleAudit();
  await writeDemoAudit(root, [fixture]);
  const first = aggregateAudit(await readAuditDirectory(root), { mode: "simulated-test" });
  const accepted = findEvent(fixture, "suggestion.decided");
  const producerId = "abc00002-0000-4000-8000-000000000000";
  const common = {
    ...fixture.events[0], schemaVersion: 1, auditSessionId: fixture.manifest.auditSessionId, producerInstanceId: producerId,
    producer: "extension", workflowId: null, operationId: null, causedByEventId: null,
    occurredAt: "2026-09-16T09:00:00.000Z", recordedAt: "2026-09-16T09:00:00.000Z",
  };
  const started = AuditEventSchema.parse({ ...common, eventId: "abc00003-0000-4000-8000-000000000000", sequence: 1, eventType: "producer.started", payload: { appVersion: "0.3.0" } });
  const retry = AuditEventSchema.parse({ ...accepted, producerInstanceId: producerId, sequence: 2, recordedAt: "2026-09-16T09:00:00.001Z" });
  const stopped = AuditEventSchema.parse({
    ...common, eventId: "abc00004-0000-4000-8000-000000000000", sequence: 3,
    eventType: "producer.stopped", payload: { reason: "normal" }, causedByEventId: accepted.eventId,
  });
  await writeFile(join(root, "sessions", `${fixture.manifest.auditSessionId}.session`, "events", `${producerId}.jsonl`), stream([started, retry, stopped]));
  const reread = aggregateAudit(await readAuditDirectory(root), { mode: "simulated-test" });
  assert.deepEqual(reread.metrics, first.metrics);
  assert.equal(reread.quality.duplicateEvents, 1);
  const beforeRetry = aggregateAudit(await readAuditDirectory(root), {
    mode: "simulated-test", asOf: "2026-09-16T08:59:59.999Z",
  });
  assert.deepEqual(beforeRetry.metrics, first.metrics);
  assert.equal(beforeRetry.quality.duplicateEvents, 0);
  assert.deepEqual(aggregateAudit(await readAuditDirectory(root), { mode: "simulated-test" }).metrics, first.metrics);
  const content = await readFile(streamPath(root, fixture), "utf8");
  assert.equal(content, stream(fixture.events));
});

test("a conflicting retry after a cutoff cannot retroactively invalidate the earlier snapshot", async (context) => {
  const root = await directory(context);
  const fixture = createWorkedExampleAudit();
  await writeDemoAudit(root, [fixture]);
  const baseline = aggregateAudit(await readAuditDirectory(root), { mode: "simulated-test" });
  const accepted = findEvent(fixture, "suggestion.decided");
  const producerId = "abc00014-0000-4000-8000-000000000000";
  const common = {
    ...fixture.events[0], auditSessionId: fixture.manifest.auditSessionId, producerInstanceId: producerId,
    producer: "extension", workflowId: null, operationId: null, causedByEventId: null,
    occurredAt: "2026-09-16T10:00:00.000Z", recordedAt: "2026-09-16T10:00:00.000Z",
  };
  const events = [
    AuditEventSchema.parse({
      ...common, eventId: "abc00015-0000-4000-8000-000000000000", sequence: 1,
      eventType: "producer.started", payload: { appVersion: "0.3.0" },
    }),
    AuditEventSchema.parse({
      ...accepted, producerInstanceId: producerId, sequence: 2,
      occurredAt: "2026-09-16T10:00:00.001Z", recordedAt: "2026-09-16T10:00:00.001Z",
      payload: { ...accepted.payload, choice: "rejected", acceptanceKind: null, nativeDecisionId: null },
    }),
    AuditEventSchema.parse({
      ...common, eventId: "abc00016-0000-4000-8000-000000000000", sequence: 3,
      eventType: "producer.stopped", payload: { reason: "normal" }, causedByEventId: accepted.eventId,
    }),
  ];
  await writeFile(join(root, "sessions", `${fixture.manifest.auditSessionId}.session`, "events", `${producerId}.jsonl`), stream(events));
  const historical = aggregateAudit(await readAuditDirectory(root), {
    mode: "simulated-test", asOf: "2026-09-16T09:59:59.999Z",
  });
  assert.deepEqual(historical.metrics, baseline.metrics);
  assert.ok(!historical.quality.issues.some((issue) => issue.code === "conflicting-event"));
  const current = aggregateAudit(await readAuditDirectory(root), { mode: "simulated-test" });
  assert.equal(current.metrics.excludedWorkflows, 1);
  assert.ok(current.quality.issues.some((issue) => issue.code === "conflicting-event"));
});

test("unsupported manifests and unavailable roots never turn into demo data or a complete empty report", async (context) => {
  const root = await directory(context);
  await assert.rejects(readAuditDirectory(root), (error) => error instanceof AuditError && error.code === "audit-unavailable");
  await assert.rejects(readAuditDirectory("."), AuditError);
  const fixture = createWorkedExampleAudit();
  await writeDemoAudit(root, [fixture]);
  await writeFile(join(root, "sessions", `${fixture.manifest.auditSessionId}.session`, "session.json"),
    JSON.stringify({ ...fixture.manifest, schemaVersion: 99 }));
  const report = aggregateAudit(await readAuditDirectory(root), { mode: "simulated-test" });
  assert.equal(report.quality.status, "partial");
  assert.ok(report.quality.issues.some((issue) => issue.code === "unsupported-version"));
  assert.equal(report.metrics.acceptances, 0);
  await assert.rejects(writeDemoAudit(root), /must be empty/);
});

test("unsafe redirected session paths are not read", async (context) => {
  const root = await directory(context);
  const outside = await directory(context);
  const fixture = createWorkedExampleAudit();
  await writeDemoAudit(root, [fixture]);
  const destination = join(root, "sessions", "abc00005-0000-4000-8000-000000000000.session");
  try {
    await symlink(outside, destination, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EPERM") throw error;
    context.skip("This host does not permit creating the synthetic link.");
    return;
  }
  const data = await readAuditDirectory(root);
  assert.equal(data.sessions.length, 1);
  assert.ok(data.issues.some((issue) => issue.code === "unexpected-entry"));
});

test("a corrupt event stream is reported without returning its private unexpected fields", async (context) => {
  const root = await directory(context);
  const fixture = createWorkedExampleAudit();
  await writeDemoAudit(root, [fixture]);
  await appendFile(streamPath(root, fixture), `${JSON.stringify({ ...fixture.events[0], prompt: "PRIVATE_SENTINEL" })}\n`);
  const report = aggregateAudit(await readAuditDirectory(root), { mode: "simulated-test" });
  assert.equal(report.quality.status, "partial");
  assert.equal(report.metrics.acceptances, 0);
  assert.ok(!JSON.stringify(report).includes("PRIVATE_SENTINEL"));
});

test("noninitial preparations cannot omit their predecessor or reuse themselves", () => {
  const fixture = createWorkedExampleAudit();
  const completed = structuredClone(findEvent(fixture, "preparation.completed"));
  completed.payload.snapshot.trigger = "reprepared";
  completed.payload.snapshot.revision = 2;
  assert.equal(AuditEventSchema.safeParse(completed).success, false);
  completed.payload.snapshot.previousPreparationId = completed.payload.snapshot.preparationId;
  assert.equal(AuditEventSchema.safeParse(completed).success, false);
  const started = structuredClone(findEvent(fixture, "preparation.started"));
  started.payload.trigger = "reprepared";
  assert.equal(AuditEventSchema.safeParse(started).success, false);
});

test("bounded diagnostics cannot drop later workflow exclusions after many conflicting retries", async (context) => {
  const root = await directory(context);
  const fixture = createWorkedExampleAudit();
  await writeDemoAudit(root, [fixture]);
  const decisions = fixture.events.filter((event): event is EventOf<"suggestion.decided"> =>
    event.eventType === "suggestion.decided" && event.payload.choice === "accepted");
  const first = decisions[0];
  const second = decisions[1];
  assert.ok(first && second);
  const producerId = "abc00006-0000-4000-8000-000000000000";
  const base = {
    ...fixture.events[0], producerInstanceId: producerId, workflowId: null, operationId: null, causedByEventId: null,
    occurredAt: "2026-09-16T09:00:00.000Z", recordedAt: "2026-09-16T09:00:00.000Z",
  };
  const events: AuditEvent[] = [AuditEventSchema.parse({
    ...base, eventId: "abc00007-0000-4000-8000-000000000000", sequence: 1,
    eventType: "producer.started", payload: { appVersion: "0.3.0" },
  })];
  for (const decision of [...Array.from({ length: 129 }, () => first), second]) {
    events.push(AuditEventSchema.parse({
      ...decision, producerInstanceId: producerId, sequence: events.length + 1, recordedAt: base.recordedAt,
      payload: { ...decision.payload, choice: "rejected", acceptanceKind: null, nativeDecisionId: null },
    }));
  }
  events.push(AuditEventSchema.parse({
    ...base, eventId: "abc00008-0000-4000-8000-000000000000", sequence: events.length + 1,
    eventType: "producer.stopped", payload: { reason: "normal" },
  }));
  await writeFile(join(root, "sessions", `${fixture.manifest.auditSessionId}.session`, "events", `${producerId}.jsonl`), stream(events));
  const records = await readAuditDirectory(root);
  const report = aggregateAudit(records, { mode: "simulated-test" });
  assert.equal(report.quality.issues.length, 256);
  assert.equal(report.metrics.excludedWorkflows, 2);
  assert.equal(report.metrics.acceptances, 0);
  assert.equal(report.metrics.reducedTokens, 0);
});

test("a cross-producer decision causally following an invalidation is stale, directly or transitively", async (context) => {
  for (const transitive of [false, true]) {
    const root = await directory(context);
    const fixture = createWorkedExampleAudit();
    const decision = findEvent(fixture, "suggestion.decided");
    const presented = findEvent(fixture, "suggestion.presented");
    const invalidation = AuditEventSchema.parse({
      ...findEvent(fixture, "suggestion.invalidated"),
      eventId: "abc00009-0000-4000-8000-000000000000",
      workflowId: decision.workflowId,
      occurredAt: new Date(Date.parse(presented.occurredAt) + 1).toISOString(),
      recordedAt: new Date(Date.parse(presented.recordedAt) + 1).toISOString(),
      causedByEventId: presented.eventId,
      payload: { suggestionId: decision.payload.suggestionId, reason: "revoked" },
    });
    fixture.events = fixture.events.filter((event) => event.eventId !== decision.eventId);
    fixture.events.splice(fixture.events.findIndex((event) => event.eventId === presented.eventId) + 1, 0, invalidation);
    fixture.events = fixture.events.map((event, index) => ({ ...event, sequence: index + 1 }));
    await writeDemoAudit(root, [fixture]);
    const producerId = "abc00010-0000-4000-8000-000000000000";
    const started = AuditEventSchema.parse({
      ...fixture.events[0], producerInstanceId: producerId, eventId: "abc00011-0000-4000-8000-000000000000",
      sequence: 1, eventType: "producer.started", payload: { appVersion: "0.3.0" },
    });
    const events: AuditEvent[] = [started];
    const intermediate = AuditEventSchema.parse({
      ...findEvent(fixture, "gate.evaluated"), producerInstanceId: producerId,
      eventId: "abc00012-0000-4000-8000-000000000000", sequence: 2,
      workflowId: decision.workflowId, causedByEventId: invalidation.eventId,
    });
    if (transitive) events.push(intermediate);
    events.push(AuditEventSchema.parse({
      ...decision, producerInstanceId: producerId, sequence: events.length + 1,
      causedByEventId: transitive ? intermediate.eventId : invalidation.eventId,
    }));
    events.push(AuditEventSchema.parse({
      ...started, eventId: "abc00013-0000-4000-8000-000000000000", sequence: events.length + 1,
      eventType: "producer.stopped", payload: { reason: "normal" }, causedByEventId: decision.eventId,
    }));
    await writeFile(join(root, "sessions", `${fixture.manifest.auditSessionId}.session`, "events", `${producerId}.jsonl`), stream(events));
    const report = aggregateAudit(await readAuditDirectory(root), { mode: "simulated-test" });
    assert.equal(report.metrics.excludedWorkflows, 1, JSON.stringify(report.quality.issues));
    assert.equal(report.metrics.acceptances, 2);
    assert.equal(report.metrics.reducedTokens, 5_600);
    assert.ok(report.quality.issues.some((issue) => issue.code === "stale-decision"));
  }
});
