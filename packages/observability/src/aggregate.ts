import { isDeepStrictEqual } from "node:util";
import { AuditError, AuditFilterSchema, AUDIT_LIMITS } from "./contracts.js";
import type { AuditEvent, AuditEvidenceCoverage, AuditFilter, AuditManifest, EventOf } from "./contracts.js";
import type {
  AuditAssessmentMetrics, AuditDashboardData, AuditIssue, AuditMetrics, AuditOfferView,
  AuditEvidenceCoverageMetrics, AuditEvidenceCoverageParameterMetric, AuditEvidenceCoverageView,
  AuditModelSelectionMetrics, AuditModelSelectionView, AuditPreparationView, AuditReason,
  AuditSessionDetail, AuditSessionSummary, AuditTrendPoint, ContextSignalId, CoverageWorkflow,
} from "./dashboard.js";
import type { AuditDataset, AuditSessionRecords } from "./reader.js";
import { auditIssue, logicalEvent } from "./reader.js";
import { timelineEvent } from "./timeline.js";

const METRIC_COUNTS = [
  "sessions", "workflows", "assessments", "suggestions", "acceptances", "acceptedContexts", "originalTokens",
  "finalTokens", "reducedTokens", "rejected", "cancelled", "invalidated", "pending",
  "evidenceUpdates", "submissions", "submitted", "failedSubmissions", "cancelledSubmissions",
  "unknownSubmissions", "excludedWorkflows",
] as const;
const CONTEXT_SIGNAL_IDS: ContextSignalId[] = ["CQ-01", "CQ-02", "CQ-03", "CQ-04", "CQ-05", "CQ-06", "CQ-07"];
const COVERAGE_WORKFLOWS: CoverageWorkflow[] = ["ci-failure", "bug-fix"];

function coverageView(coverage: AuditEvidenceCoverage | null): AuditEvidenceCoverageView | null {
  return coverage === null ? null : {
    workflow: coverage.workflow,
    status: coverage.status,
    coverage: coverage.coverage,
    verdict: coverage.verdict,
    action: coverage.action,
    hasConflicts: coverage.hasConflicts,
    thresholds: { ...coverage.thresholds },
    evaluatedEvidence: coverage.evidenceSet.evaluatedOccurrenceCount,
    totalEvidence: coverage.evidenceSet.totalOccurrenceCount,
    evidenceTruncated: coverage.evidenceSet.truncated,
    parameters: coverage.parameters.map((parameter) => ({
      id: parameter.id,
      status: parameter.status,
      normalizedWeight: parameter.normalizedWeight,
      earnedPoints: parameter.earnedPoints,
      conflict: parameter.conflict,
    })),
    failedGateIds: [...coverage.failedGateIds],
    reportDigest: coverage.reportDigest,
  };
}

function add(left: number, right: number): number {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) throw new AuditError("invalid-audit", "Audit totals exceed exact safe-integer accounting.");
  return sum;
}

export function emptyMetrics(): AuditMetrics {
  return {
    sessions: 0, workflows: 0, assessments: 0, suggestions: 0, acceptances: 0, acceptedContexts: 0,
    originalTokens: 0, finalTokens: 0, reducedTokens: 0, reductionPercent: null, acceptanceRate: null,
    rejected: 0, cancelled: 0, invalidated: 0, pending: 0, evidenceUpdates: 0,
    submissions: 0, submitted: 0, failedSubmissions: 0, cancelledSubmissions: 0, unknownSubmissions: 0,
    preparationLatency: { p50Ms: null, p95Ms: null, samples: 0 },
    gates: { allow: 0, caution: 0, deny: 0 },
    excludedWorkflows: 0,
  };
}

function finishMetrics(metrics: AuditMetrics, latencies: readonly number[]): void {
  metrics.reductionPercent = metrics.originalTokens === 0 ? null : metrics.reducedTokens / metrics.originalTokens * 100;
  metrics.acceptanceRate = metrics.suggestions === 0 ? null : metrics.acceptances / metrics.suggestions * 100;
  const sorted = [...latencies].sort((a, b) => a - b);
  const percentile = (p: number): number | null => sorted.length === 0 ? null : sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? null;
  metrics.preparationLatency = { p50Ms: percentile(0.5), p95Ms: percentile(0.95), samples: sorted.length };
}

const MAX_TREND_DAYS = 186;

// A day with no recorded activity is a real zero, not a missing sample: emitting it keeps
// a trend line continuous instead of silently closing the gap between distant dates.
function continuousTrend(days: ReadonlyMap<string, AuditTrendPoint>): AuditTrendPoint[] {
  const points = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  const first = points.at(0)?.date;
  const last = points.at(-1)?.date;
  if (first === undefined || last === undefined) return points;
  const span = Math.round((Date.parse(`${last}T00:00:00.000Z`) - Date.parse(`${first}T00:00:00.000Z`)) / 86_400_000) + 1;
  if (!Number.isFinite(span) || span <= points.length || span > MAX_TREND_DAYS) return points;
  const filled: AuditTrendPoint[] = [];
  for (let index = 0; index < span; index += 1) {
    const date = new Date(Date.parse(`${first}T00:00:00.000Z`) + index * 86_400_000).toISOString().slice(0, 10);
    filled.push(days.get(date) ?? {
      date, sessions: 0, suggestions: 0, acceptances: 0, originalTokens: 0, finalTokens: 0, reducedTokens: 0,
    });
  }
  return filled;
}

interface SessionAnalysis {
  summary: AuditSessionSummary;
  events: AuditEvent[];
  preparations: AuditPreparationView[];
  offers: AuditOfferView[];
  modelSelections: AuditModelSelectionView[];
  issues: AuditIssue[];
  latencies: number[];
  reasons: Map<string, number>;
  latestAssessments: AuditPreparationView[];
  /** Write gates that recorded the exact Evidence Coverage report they enforced. */
  explainedGates: number;
}

function reconcileDataset(dataset: AuditDataset, asOf: string): AuditDataset {
  const cutoff = Date.parse(asOf);
  const sessions: AuditSessionRecords[] = dataset.sessions.map((session): AuditSessionRecords => ({
    ...session,
    events: [],
    issues: [...session.issues],
    totalRecords: 0,
    validRecords: 0,
    duplicateEvents: 0,
    excludedWorkflowIds: [],
    excludeAllWorkflows: false,
  }));
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  const exclusions = new Map<string, Set<string>>();
  const seen = new Map<string, { event: AuditEvent; session: AuditSessionRecords }>();
  const events = dataset.sessions.flatMap((session) => session.events.map((event) => ({ event, sessionId: session.id })))
    .filter(({ event }) => Date.parse(event.recordedAt) <= cutoff)
    .sort((left, right) => Date.parse(left.event.recordedAt) - Date.parse(right.event.recordedAt)
      || left.sessionId.localeCompare(right.sessionId)
      || left.event.producerInstanceId.localeCompare(right.event.producerInstanceId)
      || left.event.sequence - right.event.sequence);
  function exclude(session: AuditSessionRecords, workflowId: string | null): void {
    if (workflowId === null) session.excludeAllWorkflows = true;
    else {
      const ids = exclusions.get(session.id) ?? new Set<string>();
      ids.add(workflowId);
      exclusions.set(session.id, ids);
    }
  }
  for (const { event, sessionId } of events) {
    const session = sessionById.get(sessionId);
    if (session === undefined) continue;
    session.totalRecords += 1;
    const previous = seen.get(event.eventId);
    if (previous === undefined) {
      seen.set(event.eventId, { event, session });
      session.events.push(event);
    } else if (isDeepStrictEqual(logicalEvent(previous.event), logicalEvent(event))) {
      session.duplicateEvents += 1;
    } else {
      exclude(session, event.workflowId);
      exclude(previous.session, previous.event.workflowId);
      session.issues.push(auditIssue("conflicting-event", session.id, "error", event.workflowId));
      previous.session.issues.push(auditIssue("conflicting-event", previous.session.id, "error", previous.event.workflowId));
    }
  }
  for (const session of sessions) {
    session.validRecords = session.events.length;
    session.excludedWorkflowIds = [...(exclusions.get(session.id) ?? [])];
    session.issues = session.issues.slice(0, AUDIT_LIMITS.maxIssues);
  }
  return { sessions, issues: [...dataset.issues], observedAt: dataset.observedAt };
}

function analyzeSession(records: AuditSessionRecords, manifest: AuditManifest, asOf: string): SessionAnalysis {
  const events = records.events.filter((event) => Date.parse(event.recordedAt) <= Date.parse(asOf));
  const issues = [...records.issues];
  const excluded = new Set([
    ...records.excludedWorkflowIds,
    ...issues.filter((issue) => issue.severity === "error" && issue.workflowId !== null).map((issue) => issue.workflowId),
  ]);
  const eventById = new Map(events.map((event) => [event.eventId, event]));
  const workflows = new Set(events.flatMap((event) => event.workflowId === null ? [] : [event.workflowId]));
  if (records.excludeAllWorkflows) for (const id of workflows) excluded.add(id);
  const starts = new Map<string, EventOf<"preparation.started">>();
  const preparations = new Map<string, EventOf<"preparation.completed">>();
  const presentations = new Map<string, EventOf<"suggestion.presented">>();
  const decisions = new Map<string, EventOf<"suggestion.decided">>();
  const decisionByOffer = new Map<string, EventOf<"suggestion.decided">>();
  const invalidations = new Map<string, EventOf<"suggestion.invalidated">[]>();
  const submissions = new Map<string, EventOf<"submission.started">>();
  const finishes = new Map<string, EventOf<"submission.finished">>();
  const modelSelections = new Map<string, EventOf<"model-selection.assessed">>();
  const modelDecisions = new Map<string, EventOf<"model-selection.decided">>();
  const failures = new Map<string, EventOf<"operation.failed">>();
  const problem = (workflowId: string | null, code: string, message: string) => {
    if (!issues.some((issue) => issue.workflowId === workflowId && issue.code === code)) {
      issues.push({ code, message, workflowId, sessionId: records.id, severity: "error" });
    }
    if (workflowId !== null) excluded.add(workflowId);
    else for (const id of workflows) excluded.add(id);
  };
  const register = <T extends AuditEvent>(map: Map<string, T>, id: string, event: T) => {
    const old = map.get(id);
    if (old === undefined) map.set(id, event);
    else if (old.workflowId !== event.workflowId || !isDeepStrictEqual(old.payload, event.payload)) {
      problem(old.workflowId, "conflicting-identity", "An entity identity was reused with conflicting audit facts.");
      problem(event.workflowId, "conflicting-identity", "An entity identity was reused with conflicting audit facts.");
    }
  };
  for (const event of events) {
    switch (event.eventType) {
      case "preparation.started": register(starts, event.payload.preparationId, event); break;
      case "preparation.completed": register(preparations, event.payload.snapshot.preparationId, event); break;
      case "suggestion.presented": register(presentations, event.payload.suggestionId, event); break;
      case "suggestion.decided":
        register(decisions, event.payload.decisionId, event);
        register(decisionByOffer, event.payload.suggestionId, event);
        break;
      case "suggestion.invalidated": {
        const list = invalidations.get(event.payload.suggestionId) ?? [];
        list.push(event);
        invalidations.set(event.payload.suggestionId, list);
        break;
      }
      case "submission.started": register(submissions, event.payload.attemptId, event); break;
      case "submission.finished": register(finishes, event.payload.attemptId, event); break;
      case "model-selection.assessed": register(modelSelections, event.payload.adviceId, event); break;
      case "model-selection.decided": register(modelDecisions, event.payload.adviceId, event); break;
      case "operation.failed":
        if (event.operationId !== null) register(failures, event.operationId, event);
        break;
      case "audit.gap": issues.push(auditIssue("audit-gap", records.id, "warning", event.workflowId)); break;
    }
  }
  // Resolve references before calculating any totals; file arrival order is not causality.
  const dependents = new Map<string, string[]>();
  const incoming = new Map<string, number>();
  for (const event of events) {
    const parent = event.causedByEventId;
    incoming.set(event.eventId, parent !== null && eventById.has(parent) ? 1 : 0);
    if (parent !== null) {
      const prior = eventById.get(parent);
      if (prior === undefined) problem(event.workflowId, "missing-cause", "A declared causal predecessor is absent from this recording snapshot.");
      else {
        if (prior.producerInstanceId === event.producerInstanceId && prior.sequence >= event.sequence) {
          problem(event.workflowId, "invalid-causality", "A producer event points forward within its own ordered stream.");
        }
        const children = dependents.get(parent) ?? [];
        children.push(event.eventId);
        dependents.set(parent, children);
      }
    }
  }
  const queue = events.filter((event) => incoming.get(event.eventId) === 0).map((event) => event.eventId);
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    if (id === undefined) continue;
    for (const child of dependents.get(id) ?? []) {
      incoming.set(child, 0);
      queue.push(child);
    }
  }
  for (const event of events) {
    if (incoming.get(event.eventId) !== 0) problem(event.workflowId, "causal-cycle", "The declared event links contain a cycle.");
  }

  const revisions = new Map<string, string>();
  for (const event of preparations.values()) {
    const snapshot = event.payload.snapshot;
    const start = starts.get(snapshot.preparationId);
    if (start === undefined || start.workflowId !== event.workflowId || start.operationId !== event.operationId
      || start.payload.previousPreparationId !== snapshot.previousPreparationId || start.payload.trigger !== snapshot.trigger) {
      problem(event.workflowId, "missing-preparation-start", "A prepared snapshot has no matching explicit preparation attempt.");
    }
    if (event.operationId !== null && failures.has(event.operationId)) {
      problem(event.workflowId, "conflicting-terminal", "One preparation is recorded as both successful and failed.");
    }
    const key = `${event.workflowId}:${snapshot.revision}`;
    const priorId = revisions.get(key);
    if (priorId !== undefined && priorId !== snapshot.preparationId) problem(event.workflowId, "conflicting-revision", "Two preparations claim the same workflow revision.");
    revisions.set(key, snapshot.preparationId);
    if (snapshot.previousPreparationId !== null) {
      const previous = preparations.get(snapshot.previousPreparationId);
      if (previous === undefined || previous.workflowId !== event.workflowId || previous.payload.snapshot.revision + 1 !== snapshot.revision) {
        problem(event.workflowId, "missing-preparation-parent", "A revised preparation has no matching previous revision.");
      }
    }
  }
  for (const event of presentations.values()) {
    const preparation = preparations.get(event.payload.preparationId);
    const binding = event.payload.reviewedBinding;
    const classification = binding.pipeline.classification;
    if (preparation === undefined || preparation.workflowId !== event.workflowId
      || preparation.payload.snapshot.caseHandle !== binding.caseHandle
      || preparation.payload.snapshot.pipeline.assessmentDigest !== binding.pipeline.assessment.digest
      || preparation.payload.snapshot.pipeline.projectionDigest !== binding.pipeline.projection.digest
      || preparation.payload.snapshot.pipeline.projectionKind !== binding.pipeline.projection.kind
      || !("label" in classification)
      || preparation.payload.snapshot.contextAssessment.classification !== classification.label) {
      problem(event.workflowId, "unbound-presentation", "A presented offer does not match its recorded prepared context.");
    }
  }
  for (const event of modelSelections.values()) {
    const preparation = preparations.get(event.payload.preparationId);
    if (preparation === undefined || preparation.workflowId !== event.workflowId) {
      problem(event.workflowId, "unbound-model-selection", "Model advice references an absent or unrelated context assessment.");
    }
  }
  for (const event of modelDecisions.values()) {
    const assessed = modelSelections.get(event.payload.adviceId);
    if (assessed === undefined || assessed.workflowId !== event.workflowId
      || assessed.payload.preparationId !== event.payload.preparationId) {
      problem(event.workflowId, "unbound-model-decision", "A model-selection decision has no matching assessed advice.");
    }
  }
  for (const event of decisions.values()) {
    const offer = presentations.get(event.payload.suggestionId);
    if (offer === undefined || offer.workflowId !== event.workflowId || offer.payload.preparationId !== event.payload.preparationId
      || !isDeepStrictEqual(offer.payload.reviewedBinding, event.payload.reviewedBinding)) {
      problem(event.workflowId, "unbound-decision", "A human choice has no matching presented offer and reviewed binding.");
    }
    const offerInvalidations = (invalidations.get(event.payload.suggestionId) ?? [])
      .filter((invalidated) => invalidated.workflowId === event.workflowId);
    const ancestorSequences = new Map<string, number>();
    const visited = new Set<string>();
    let ancestor: AuditEvent | undefined = event;
    while (offerInvalidations.length > 0 && ancestor !== undefined && !visited.has(ancestor.eventId)) {
      visited.add(ancestor.eventId);
      ancestorSequences.set(ancestor.producerInstanceId, Math.max(ancestorSequences.get(ancestor.producerInstanceId) ?? 0, ancestor.sequence));
      ancestor = ancestor.causedByEventId === null ? undefined : eventById.get(ancestor.causedByEventId);
    }
    if (offerInvalidations.some((invalidated) =>
      (ancestorSequences.get(invalidated.producerInstanceId) ?? 0) >= invalidated.sequence)) {
      problem(event.workflowId, "stale-decision", "A human choice was recorded after that offer had already been invalidated.");
    }
  }
  for (const [id, invalidated] of invalidations) {
    const offer = presentations.get(id);
    for (const event of invalidated) {
      if (offer === undefined || offer.workflowId !== event.workflowId) problem(event.workflowId, "unknown-offer", "An invalidation references an absent offer.");
    }
  }
  for (const event of submissions.values()) {
    const decision = decisions.get(event.payload.decisionId);
    const offer = presentations.get(event.payload.suggestionId);
    const binding = event.payload.authorizedBinding;
    if (decision === undefined || offer === undefined || decision.workflowId !== event.workflowId
      || decision.payload.choice !== "accepted" || decision.payload.suggestionId !== event.payload.suggestionId
      || decision.payload.preparationId !== event.payload.preparationId
      || binding.caseHandle !== offer.payload.reviewedBinding.caseHandle
      || binding.anchorCaseHandle !== offer.payload.reviewedBinding.anchorCaseHandle
      || binding.generation !== offer.payload.reviewedBinding.generation
      || binding.revision < offer.payload.reviewedBinding.revision
      || binding.packageDigest !== offer.payload.reviewedBinding.packageDigest
      || binding.payloadDigest !== offer.payload.reviewedBinding.payloadDigest
      || !isDeepStrictEqual(binding.pipeline, offer.payload.reviewedBinding.pipeline)
      || event.payload.emittedPayloadDigest !== offer.payload.reviewedBinding.pipeline.projection.digest
      || !isDeepStrictEqual(binding.anchorPreparation, offer.payload.reviewedBinding.anchorPreparation)
      || !isDeepStrictEqual(binding.casePreparation, offer.payload.reviewedBinding.casePreparation)) {
      problem(event.workflowId, "unbound-submission", "A submission does not reference an accepted offer and its unchanged prepared subject.");
    }
  }
  for (const event of finishes.values()) {
    const start = submissions.get(event.payload.attemptId);
    if (start === undefined || start.workflowId !== event.workflowId || start.operationId !== event.operationId) {
      problem(event.workflowId, "missing-submission-start", "A submission result has no matching explicit attempt.");
    }
  }
  for (const event of events) {
    if (event.eventType === "evidence.updated") {
      const before = preparations.get(event.payload.previousPreparationId);
      const after = preparations.get(event.payload.newPreparationId);
      if (before === undefined || after === undefined || before.workflowId !== event.workflowId || after.workflowId !== event.workflowId
        || after.payload.snapshot.previousPreparationId !== before.payload.snapshot.preparationId) {
        problem(event.workflowId, "unbound-evidence-update", "An evidence update does not link two consecutive preparations in its workflow.");
      }
    } else if (event.eventType === "gate.evaluated" && event.payload.preparationId !== null
      && preparations.get(event.payload.preparationId)?.workflowId !== event.workflowId) {
      problem(event.workflowId, "unbound-gate", "A gate evaluation references an absent or unrelated preparation.");
    }
  }
  const valid = (event: AuditEvent): boolean => event.workflowId === null || !excluded.has(event.workflowId);
  const metrics = emptyMetrics();
  metrics.sessions = 1;
  metrics.workflows = [...workflows].filter((id) => !excluded.has(id)).length;
  metrics.excludedWorkflows = [...excluded].filter((id) => id !== null && workflows.has(id)).length;
  const offers: AuditOfferView[] = [];
  const acceptedPreparations = new Set<string>();
  for (const event of presentations.values()) {
    if (!valid(event) || event.workflowId === null) continue;
    const decision = decisionByOffer.get(event.payload.suggestionId);
    const invalidated = (invalidations.get(event.payload.suggestionId) ?? [])
      .some((invalidation) => invalidation.workflowId === event.workflowId && valid(invalidation));
    const state = decision?.payload.choice ?? (invalidated ? "invalidated" : "pending");
    metrics.suggestions += 1;
    if (state === "accepted") {
      metrics.acceptances += 1;
      // A superseded acceptance stays a real human choice, but its context was replaced:
      // counting it would report the same workflow's reduction twice.
      if (!invalidated) acceptedPreparations.add(event.payload.preparationId);
    } else metrics[state] += 1;
    offers.push({
      id: event.payload.suggestionId, workflowId: event.workflowId, preparationId: event.payload.preparationId,
      presentedAt: event.occurredAt, decidedAt: decision?.occurredAt ?? null, state, valid: !invalidated,
      acceptanceKind: decision?.payload.acceptanceKind ?? null, surface: event.payload.surface,
    });
  }
  const preparationViews: AuditPreparationView[] = [];
  const modelSelectionViews: AuditModelSelectionView[] = [];
  const latencies: number[] = [];
  for (const event of preparations.values()) {
    if (!valid(event) || event.workflowId === null) continue;
    const snapshot = event.payload.snapshot;
    const assessment = snapshot.contextAssessment;
    metrics.assessments += 1;
    const contributes = acceptedPreparations.has(snapshot.preparationId);
    if (contributes) {
      metrics.acceptedContexts += 1;
      metrics.originalTokens = add(metrics.originalTokens, assessment.tokens.original);
      metrics.finalTokens = add(metrics.finalTokens, assessment.tokens.final);
      metrics.reducedTokens = add(metrics.reducedTokens, assessment.tokens.reduced);
    }
    if (event.payload.duration.milliseconds !== null) latencies.push(event.payload.duration.milliseconds);
    preparationViews.push({
      id: snapshot.preparationId, workflowId: event.workflowId, revision: snapshot.revision,
      previousId: snapshot.previousPreparationId, trigger: snapshot.trigger, occurredAt: event.occurredAt,
      originalTokens: assessment.tokens.original, finalTokens: assessment.tokens.final,
      reducedTokens: assessment.tokens.reduced, reducedPercent: assessment.tokens.reducedPercent,
      contributesToSavings: contributes, sourceCount: snapshot.sourceCount,
      classification: assessment.classification, intentConfidence: assessment.intentConfidence,
      reason: assessment.reason, reasonTruncated: assessment.reasonTruncated,
      signals: assessment.signals,
      missingOrIncompleteEvidence: assessment.missingOrIncompleteEvidence,
      evidenceCoverage: coverageView(snapshot.evidenceCoverage),
      pipeline: snapshot.pipeline,
    });
  }
  for (const event of modelSelections.values()) {
    if (!valid(event) || event.workflowId === null) continue;
    const decision = modelDecisions.get(event.payload.adviceId);
    modelSelectionViews.push({
      ...event.payload.selection,
      adviceId: event.payload.adviceId,
      workflowId: event.workflowId,
      preparationId: event.payload.preparationId,
      assessedAt: event.occurredAt,
      decisionAt: decision?.occurredAt ?? null,
      choice: decision?.payload.choice ?? null,
      decision: decision?.payload.decision ?? (event.payload.selection.status === "unavailable" ? "unavailable" : "pending"),
      observedCurrentModelId: decision?.payload.observedCurrentModelId ?? event.payload.selection.currentModelId,
    });
  }
  for (const event of submissions.values()) {
    if (!valid(event)) continue;
    metrics.submissions += 1;
    const end = finishes.get(event.payload.attemptId);
    if (end?.payload.deliveryState === "submitted") metrics.submitted += 1;
    if (end === undefined || end.payload.deliveryState === "unknown") metrics.unknownSubmissions += 1;
    if (end?.payload.outcome === "failed") metrics.failedSubmissions += 1;
    if (end?.payload.outcome === "cancelled") metrics.cancelledSubmissions += 1;
  }
  const reasons = new Map<string, number>();
  let explainedGates = 0;
  for (const event of events) {
    if (!valid(event)) continue;
    if (event.eventType === "evidence.updated") metrics.evidenceUpdates += 1;
    if (event.eventType === "gate.evaluated") {
      metrics.gates[event.payload.effectivePermission] += 1;
      if (event.payload.evidenceCoverage !== null) explainedGates += 1;
      for (const reason of event.payload.reasonCodes) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    } else if (event.eventType === "operation.failed") {
      reasons.set(event.payload.reasonCode, (reasons.get(event.payload.reasonCode) ?? 0) + 1);
    }
  }
  finishMetrics(metrics, latencies);
  preparationViews.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || a.revision - b.revision || a.id.localeCompare(b.id));
  modelSelectionViews.sort((a, b) => Date.parse(a.assessedAt) - Date.parse(b.assessedAt) || a.adviceId.localeCompare(b.adviceId));
  const latestByWorkflow = new Map<string, AuditPreparationView>();
  for (const preparation of preparationViews) {
    const previous = latestByWorkflow.get(preparation.workflowId);
    if (previous === undefined || preparation.revision > previous.revision
      || (preparation.revision === previous.revision && Date.parse(preparation.occurredAt) > Date.parse(previous.occurredAt))) {
      latestByWorkflow.set(preparation.workflowId, preparation);
    }
  }
  const latestAssessments = [...latestByWorkflow.values()];
  const latest = preparationViews.at(-1);
  const latestModelSelection = modelSelectionViews.at(-1);
  const ended = events.some((event) => event.eventType === "session.ended");
  const hasError = excluded.size > 0 || issues.some((issue) => issue.severity === "error");
  const recordingIssue = issues.some((issue) => issue.code !== "stream-unclosed");
  const status = hasError && metrics.workflows === 0 && workflows.size > 0 ? "invalid"
    : recordingIssue ? "partial" : ended ? "ended" : "unclosed";
  return {
    summary: {
      id: manifest.auditSessionId,
      title: latest === undefined ? "Session recording"
        : `${latest.classification === "ci_failure" ? "CI failure" : "Bug fix"} / ${latest.sourceCount} source${latest.sourceCount === 1 ? "" : "s"}`,
      startedAt: manifest.startedAt, lastObservedAt: events.at(-1)?.recordedAt ?? manifest.startedAt,
      host: manifest.host, platform: manifest.platform, appVersion: manifest.appVersion,
      runMode: manifest.runMode, flows: manifest.instrumentedFlows, status,
      latestAssessment: latest === undefined ? null : {
        classification: latest.classification,
        intentConfidence: latest.intentConfidence,
        reducedPercent: latest.reducedPercent,
        signalHits: latest.signals.filter((signal) => signal.hit).length,
        missingEvidence: latest.missingOrIncompleteEvidence.length,
      },
      latestEvidenceCoverage: latest?.evidenceCoverage === undefined || latest.evidenceCoverage === null ? null : {
        workflow: latest.evidenceCoverage.workflow,
        coverage: latest.evidenceCoverage.coverage,
        verdict: latest.evidenceCoverage.verdict,
        action: latest.evidenceCoverage.action,
        failedGates: latest.evidenceCoverage.failedGateIds.length,
      },
      latestModelSelection: latestModelSelection === undefined ? null : {
        status: latestModelSelection.status,
        action: latestModelSelection.action,
        currentModelId: latestModelSelection.currentModelId,
        recommendedModelId: latestModelSelection.recommendedModelId,
        decision: latestModelSelection.decision,
      },
      eventCount: events.length, issueCount: issues.length, metrics,
    },
    events, preparations: preparationViews, offers, modelSelections: modelSelectionViews,
    issues: issues.slice(0, AUDIT_LIMITS.maxIssues),
    latencies, reasons, latestAssessments, explainedGates,
  };
}

function assessmentMetrics(analyses: readonly SessionAnalysis[]): AuditAssessmentMetrics {
  const assessments = analyses.flatMap((analysis) => analysis.latestAssessments);
  const classificationCounts = new Map<AuditPreparationView["classification"], number>();
  const signalHits = new Map(CONTEXT_SIGNAL_IDS.map((id) => [id, 0]));
  const missing = new Map<string, { requirement: string; status: "absent" | "partial"; count: number }>();
  let confidence = 0;
  for (const assessment of assessments) {
    confidence += assessment.intentConfidence;
    classificationCounts.set(assessment.classification, (classificationCounts.get(assessment.classification) ?? 0) + 1);
    for (const signal of assessment.signals) {
      if (signal.hit) signalHits.set(signal.id, (signalHits.get(signal.id) ?? 0) + 1);
    }
    for (const finding of assessment.missingOrIncompleteEvidence) {
      const key = `${finding.status}:${finding.requirement}`;
      const row = missing.get(key) ?? { requirement: finding.requirement, status: finding.status, count: 0 };
      row.count += 1;
      missing.set(key, row);
    }
  }
  return {
    workflows: assessments.length,
    averageIntentConfidence: assessments.length === 0 ? null : confidence / assessments.length,
    classifications: (["ci_failure", "bug_fix"] as const).map((classification) => ({
      classification, count: classificationCounts.get(classification) ?? 0,
    })),
    signals: CONTEXT_SIGNAL_IDS.map((id) => ({ id, hits: signalHits.get(id) ?? 0, workflows: assessments.length })),
    missingEvidence: [...missing.values()].sort((left, right) =>
      right.count - left.count || left.requirement.localeCompare(right.requirement) || left.status.localeCompare(right.status)),
  };
}

function averageOf(values: readonly number[]): number | null {
  return values.length === 0 ? null : values.reduce((total, value) => total + value, 0) / values.length;
}

/**
 * Evidence Coverage is reported per preparation, not per workflow: every revision is a real
 * measurement, and a workflow's first and last scored revisions show whether adding evidence
 * actually moved the score. A preparation with no recorded report is counted as unscored
 * rather than as a zero, because an absent measurement is not a low one.
 */
function evidenceCoverageMetrics(analyses: readonly SessionAnalysis[]): AuditEvidenceCoverageMetrics {
  const preparations = analyses.flatMap((analysis) => analysis.preparations);
  const reports = preparations.flatMap((preparation) =>
    preparation.evidenceCoverage === null ? [] : [{ preparation, coverage: preparation.evidenceCoverage }]);
  const metrics: AuditEvidenceCoverageMetrics = {
    assessments: reports.length,
    scored: 0,
    unscored: preparations.length - reports.length,
    averageCoverage: null,
    acceptedAverageCoverage: null,
    verdicts: { sufficient: 0, partial: 0, insufficient: 0, invalid: 0 },
    actions: { proceed: 0, caution: 0, block: 0 },
    workflows: COVERAGE_WORKFLOWS.map((workflow) => ({ workflow, count: 0 })),
    conflicted: 0,
    truncatedEvidenceSets: 0,
    integrityFailures: 0,
    improvedWorkflows: 0,
    unchangedWorkflows: 0,
    regressedWorkflows: 0,
    averageCoverageGain: null,
    parameters: [],
    failedGates: [],
    gates: {
      evaluated: analyses.reduce((total, analysis) =>
        total + analysis.summary.metrics.gates.allow + analysis.summary.metrics.gates.caution
        + analysis.summary.metrics.gates.deny, 0),
      explained: analyses.reduce((total, analysis) => total + analysis.explainedGates, 0),
      allow: analyses.reduce((total, analysis) => total + analysis.summary.metrics.gates.allow, 0),
      caution: analyses.reduce((total, analysis) => total + analysis.summary.metrics.gates.caution, 0),
      deny: analyses.reduce((total, analysis) => total + analysis.summary.metrics.gates.deny, 0),
    },
  };
  const scores: number[] = [];
  const acceptedScores: number[] = [];
  const parameters = new Map<string, AuditEvidenceCoverageParameterMetric & { earned: number[] }>();
  const gateFailures = new Map<string, number>();
  const byWorkflow = new Map<string, { first: number; last: number }>();
  for (const { preparation, coverage } of reports) {
    metrics.verdicts[coverage.verdict] += 1;
    metrics.actions[coverage.action] += 1;
    const workflow = metrics.workflows.find((entry) => entry.workflow === coverage.workflow);
    if (workflow !== undefined) workflow.count += 1;
    if (coverage.hasConflicts) metrics.conflicted += 1;
    if (coverage.evidenceTruncated) metrics.truncatedEvidenceSets += 1;
    if (coverage.status === "invalid") metrics.integrityFailures += 1;
    if (coverage.coverage !== null) {
      metrics.scored += 1;
      scores.push(coverage.coverage);
      if (preparation.contributesToSavings) acceptedScores.push(coverage.coverage);
      const trend = byWorkflow.get(preparation.workflowId);
      if (trend === undefined) byWorkflow.set(preparation.workflowId, { first: coverage.coverage, last: coverage.coverage });
      else trend.last = coverage.coverage;
    }
    for (const parameter of coverage.parameters) {
      const row = parameters.get(parameter.id) ?? {
        id: parameter.id,
        assessments: 0,
        satisfied: 0,
        partial: 0,
        absent: 0,
        conflicting: 0,
        notApplicable: 0,
        averageEarnedPercent: null,
        earned: [],
      };
      row.assessments += 1;
      if (parameter.status === "satisfied") row.satisfied += 1;
      else if (parameter.status === "partial") row.partial += 1;
      else if (parameter.status === "absent") row.absent += 1;
      else if (parameter.status === "conflicting") row.conflicting += 1;
      else row.notApplicable += 1;
      if (parameter.status !== "not-applicable" && parameter.normalizedWeight > 0) {
        row.earned.push(parameter.earnedPoints / parameter.normalizedWeight * 100);
      }
      parameters.set(parameter.id, row);
    }
    for (const id of coverage.failedGateIds) gateFailures.set(id, (gateFailures.get(id) ?? 0) + 1);
  }
  const gains: number[] = [];
  for (const { first, last } of byWorkflow.values()) {
    gains.push(last - first);
    if (last > first) metrics.improvedWorkflows += 1;
    else if (last < first) metrics.regressedWorkflows += 1;
    else metrics.unchangedWorkflows += 1;
  }
  metrics.averageCoverage = averageOf(scores);
  metrics.acceptedAverageCoverage = averageOf(acceptedScores);
  metrics.averageCoverageGain = averageOf(gains);
  metrics.parameters = [...parameters.values()]
    .map(({ earned, ...row }) => ({ ...row, averageEarnedPercent: averageOf(earned) }))
    .sort((left, right) =>
      (right.absent + right.conflicting) - (left.absent + left.conflicting)
      || left.id.localeCompare(right.id));
  metrics.failedGates = [...gateFailures.entries()]
    .map(([id, count]) => ({ id, count }))
    .sort((left, right) => right.count - left.count || left.id.localeCompare(right.id));
  return metrics;
}

function modelSelectionMetrics(analyses: readonly SessionAnalysis[]): AuditModelSelectionMetrics {
  const selections = analyses.flatMap((analysis) => analysis.modelSelections);
  return {
    assessments: selections.length,
    ready: selections.filter((selection) => selection.status === "ready").length,
    unavailable: selections.filter((selection) => selection.status === "unavailable").length,
    recommendations: selections.filter((selection) => selection.action === "recommend-model").length,
    keepCurrent: selections.filter((selection) => selection.action === "keep-current").length,
    gatherEvidence: selections.filter((selection) => selection.action === "gather-evidence").length,
    decisions: {
      accepted: selections.filter((selection) => selection.decision === "accepted").length,
      rejected: selections.filter((selection) => selection.decision === "rejected").length,
      unconfirmed: selections.filter((selection) => selection.decision === "unconfirmed").length,
      unavailable: selections.filter((selection) => selection.decision === "unavailable").length,
      pending: selections.filter((selection) => selection.decision === "pending").length,
    },
  };
}

function selected(manifest: AuditManifest, filter: AuditFilter, asOf: string): boolean {
  const started = Date.parse(manifest.startedAt);
  const from = filter.from === undefined ? null
    : Date.parse(`${filter.from}T${filter.fromTime ?? "00:00"}:00.000Z`);
  const to = filter.to === undefined ? null
    : Date.parse(`${filter.to}T${filter.toTime ?? "23:59"}:59.999Z`);
  return (filter.mode === "all" || manifest.runMode === filter.mode) && Date.parse(manifest.startedAt) <= Date.parse(asOf)
    && (from === null || started >= from) && (to === null || started <= to);
}

function parseFilter(input: unknown): AuditFilter {
  const result = AuditFilterSchema.safeParse(input);
  if (!result.success) throw new AuditError("invalid-query", "Use supported modes, real calendar dates, an ordered date range, and a UTC cutoff.");
  return result.data;
}

export function aggregateAudit(dataset: AuditDataset, input: unknown = {}): AuditDashboardData {
  const filter = parseFilter(input);
  const asOf = filter.asOf ?? dataset.observedAt;
  const snapshot = reconcileDataset(dataset, asOf);
  const availableModes = new Map<AuditManifest["runMode"], number>();
  const analyses: SessionAnalysis[] = [];
  const rootIssues = [...snapshot.issues];
  for (const session of snapshot.sessions) {
    if (session.manifest === null) {
      rootIssues.push(...session.issues);
      continue;
    }
    availableModes.set(session.manifest.runMode, (availableModes.get(session.manifest.runMode) ?? 0) + 1);
    if (selected(session.manifest, filter, asOf)) analyses.push(analyzeSession(session, session.manifest, asOf));
  }
  const metrics = emptyMetrics();
  const latencies: number[] = [];
  const days = new Map<string, AuditTrendPoint>();
  const reasons = new Map<string, number>();
  for (const analysis of analyses) {
    for (const key of METRIC_COUNTS) metrics[key] = add(metrics[key], analysis.summary.metrics[key]);
    for (const key of ["allow", "caution", "deny"] as const) metrics.gates[key] = add(metrics.gates[key], analysis.summary.metrics.gates[key]);
    latencies.push(...analysis.latencies);
    const date = analysis.summary.startedAt.slice(0, 10);
    const day = days.get(date) ?? { date, sessions: 0, suggestions: 0, acceptances: 0, originalTokens: 0, finalTokens: 0, reducedTokens: 0 };
    for (const key of ["sessions", "suggestions", "acceptances", "originalTokens", "finalTokens", "reducedTokens"] as const) {
      day[key] = add(day[key], analysis.summary.metrics[key]);
    }
    days.set(date, day);
    for (const [code, count] of analysis.reasons) reasons.set(code, (reasons.get(code) ?? 0) + count);
  }
  finishMetrics(metrics, latencies);
  const issues = [...rootIssues, ...analyses.flatMap((analysis) => analysis.issues)];
  const included = new Set(analyses.map((analysis) => analysis.summary.id));
  const reasonRows: AuditReason[] = [...reasons].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  return {
    schemaVersion: 1, metricDefinitionVersion: "context-overflow-metrics-v4",
    generatedAt: dataset.observedAt, asOf,
    counting: { basis: "context-assessment-v1", method: "estimate" },
    source: { kind: "local-files", readOnly: true, label: "Pinned local session files" },
    availableModes: [...availableModes].map(([mode, sessions]) => ({ mode, sessions })),
    filters: {
      mode: filter.mode,
      from: filter.from ?? null,
      to: filter.to ?? null,
      fromTime: filter.fromTime ?? null,
      toTime: filter.toTime ?? null,
    },
    metrics, assessment: assessmentMetrics(analyses),
    evidenceCoverage: evidenceCoverageMetrics(analyses),
    modelSelection: modelSelectionMetrics(analyses),
    sessions: analyses.map((analysis) => analysis.summary).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || a.id.localeCompare(b.id)),
    trend: continuousTrend(days), reasons: reasonRows,
    quality: {
      status: issues.some((issue) => issue.severity === "error" || issue.code === "audit-gap" || issue.code === "truncated-tail")
        ? "partial" : analyses.length === 0 ? "empty" : "complete",
      totalSessions: snapshot.sessions.length, includedSessions: analyses.length,
      unclosedSessions: analyses.filter((analysis) => !analysis.events.some((event) => event.eventType === "session.ended")).length,
      affectedSessions: new Set(issues.flatMap((issue) => issue.sessionId === null ? [] : [issue.sessionId])).size,
      totalRecords: snapshot.sessions.filter((session) => included.has(session.id)).reduce((sum, session) => sum + session.totalRecords, 0),
      validRecords: analyses.reduce((sum, analysis) => sum + analysis.events.length, 0),
      duplicateEvents: snapshot.sessions.filter((session) => included.has(session.id)).reduce((sum, session) => sum + session.duplicateEvents, 0),
      excludedWorkflows: metrics.excludedWorkflows, issues: issues.slice(0, AUDIT_LIMITS.maxIssues),
    },
  };
}

export function auditSessionDetail(dataset: AuditDataset, id: string, options: { asOf?: string; offset?: number; limit?: number } = {}): AuditSessionDetail {
  const filter = parseFilter({ ...(options.asOf === undefined ? {} : { asOf: options.asOf }) });
  const offset = options.offset ?? 0;
  const limit = options.limit ?? 80;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new AuditError("invalid-query", "Use a nonnegative event offset and a page size from 1 to 200.");
  }
  const asOf = filter.asOf ?? dataset.observedAt;
  const record = reconcileDataset(dataset, asOf).sessions.find((session) => session.id === id);
  if (record?.manifest === null || record === undefined) throw new AuditError("session-not-found", "This session is absent or its manifest cannot be interpreted.");
  if (Date.parse(record.manifest.startedAt) > Date.parse(asOf)) throw new AuditError("session-not-found", "This recording had not started at the selected cutoff.");
  const analysis = analyzeSession(record, record.manifest, asOf);
  const timeline = [...analysis.events].sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || a.producerInstanceId.localeCompare(b.producerInstanceId) || a.sequence - b.sequence);
  if (offset > timeline.length) throw new AuditError("invalid-query", "The requested event offset is beyond this session.");
  const end = Math.min(timeline.length, offset + limit);
  return {
    session: analysis.summary, preparations: analysis.preparations, offers: analysis.offers,
    modelSelections: analysis.modelSelections,
    timeline: { events: timeline.slice(offset, end).map(timelineEvent), total: timeline.length, offset, nextOffset: end < timeline.length ? end : null },
    issues: analysis.issues,
  };
}
