import { mkdir, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  ContextAssessmentSchema, evidenceCoverageV2Registry, hashText, utf8EstimateTokenizer,
} from "@context-overflow/core";
import { LocalFileScope } from "@context-overflow/intake";
import { ModelSelectionResultSchema } from "@context-overflow/model-selection";
import { PipelineReviewBindingSchema } from "@context-overflow/review";
import {
  AuditError, AuditEventSchema, AuditEvidenceCoverageSchema, AuditManifestSchema,
  PreparationSnapshotSchema,
} from "./contracts.js";
import type {
  AuditEvent, AuditEventType, AuditEvidenceCoverage, AuditEvidenceCoverageGateFact, AuditManifest,
  EventOf, PreparationSnapshot,
} from "./contracts.js";
import type { AuditFlow, ContextClassification, CoverageWorkflow } from "./dashboard.js";
import type { AuditDataset } from "./reader.js";
import { projectModelSelectionResult } from "./model-selection.js";
import { projectContextAssessment } from "./snapshot.js";

export interface SyntheticAuditSession {
  manifest: AuditManifest;
  producerId: string;
  events: AuditEvent[];
}

type PipelineReviewBinding = ReturnType<typeof PipelineReviewBindingSchema.parse>;
interface PreparedFixture { snapshot: PreparationSnapshot; binding: PipelineReviewBinding }
interface OfferedFixture { id: string; workflowId: string; preparation: PreparedFixture }
interface ChoiceFixture { id: string; binding: PipelineReviewBinding }

const TOKENIZER = { name: "utf8-bytes-div-4", version: "1", method: "estimate" } as const;
const REFERENCE_DATE = "2026-09-16T08:00:00.000Z";
const SIGNAL_IDS = ["CQ-01", "CQ-02", "CQ-03", "CQ-04", "CQ-05", "CQ-06", "CQ-07"] as const;
type RequirementId = "failure-signal" | "failure-type" | "failure-location" | "causal-chain" | "implicated-source" | "reproduction";
type EvidenceStatus = "present" | "partial" | "absent";

// Requirement gaps in this manufactured session map onto the Evidence Coverage parameters that
// would carry them, so the demo dashboard shows a score derived from the same evidence story
// the rest of the fixture tells, at the registry's real weights.
const COVERAGE_PARAMETER_BY_REQUIREMENT: Readonly<Record<RequirementId, string>> = Object.freeze({
  "failure-signal": "observed_failure",
  "failure-type": "evidence_completeness",
  "failure-location": "failure_locus",
  "causal-chain": "causal_chain",
  "implicated-source": "primary_failure_point_resolution",
  reproduction: "run_relevance",
});
const COVERAGE_GATE_BY_PARAMETER: Readonly<Record<string, string>> = Object.freeze({
  observed_failure: "observed-failure-present",
  failure_locus: "failure-locus-identified",
  causal_chain: "causal-connection-supported",
  evidence_completeness: "critical-evidence-complete",
  event_sequence: "failure-sequence-reconstructable",
  primary_failure_point_resolution: "primary-failure-point-derived",
});

function roundToTwo(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function syntheticEvidenceCoverage(
  workflow: CoverageWorkflow,
  states: Partial<Record<RequirementId, EvidenceStatus>>,
  digestSeed: string,
): AuditEvidenceCoverage {
  const profile = evidenceCoverageV2Registry.profile(workflow);
  const statusByParameter = new Map<string, "satisfied" | "partial" | "absent">();
  for (const [requirement, status] of Object.entries(states)) {
    if (status === undefined) continue;
    const parameter = COVERAGE_PARAMETER_BY_REQUIREMENT[requirement as RequirementId];
    statusByParameter.set(parameter, status === "present" ? "satisfied" : status === "partial" ? "partial" : "absent");
  }
  const units = { satisfied: 2, partial: 1, absent: 0 } as const;
  const applicableWeight = profile.parameters.reduce((total, parameter) => total + parameter.weight, 0);
  const possibleUnits = applicableWeight * 2;
  let earnedUnits = 0;
  const parameters = profile.parameters.map((configured) => {
    const status = statusByParameter.get(configured.id) ?? "satisfied";
    earnedUnits += configured.weight * units[status];
    return {
      id: configured.id,
      status,
      baseWeight: configured.weight,
      normalizedWeight: roundToTwo(configured.weight / applicableWeight * 100),
      earnedPoints: roundToTwo(configured.weight * units[status] / possibleUnits * 100),
      conflict: false,
    };
  });
  const failedGateIds = parameters.flatMap((parameter) => {
    const gate = COVERAGE_GATE_BY_PARAMETER[parameter.id];
    return parameter.status === "absent" && gate !== undefined ? [gate] : [];
  });
  const coverage = roundToTwo(earnedUnits / possibleUnits * 100);
  const verdict = failedGateIds.length > 0 ? "insufficient"
    : parameters.some((parameter) => parameter.status !== "satisfied") ? "partial"
      : coverage >= profile.thresholds.sufficient ? "sufficient"
        : coverage >= profile.thresholds.partial ? "partial" : "insufficient";
  const action = verdict === "sufficient" ? "proceed" : verdict === "partial" ? "caution" : "block";
  const evaluated = 24 + parameters.filter(({ status }) => status === "satisfied").length * 3;
  return AuditEvidenceCoverageSchema.parse({
    method: "evidence-coverage-v2",
    schemaVersion: 2,
    status: "available",
    workflow,
    integrity: "validated",
    coverage,
    verdict,
    action,
    proposedExitCode: verdict === "insufficient" ? 2 : 0,
    hasConflicts: false,
    thresholds: profile.thresholds,
    evidenceSet: { totalOccurrenceCount: evaluated, evaluatedOccurrenceCount: evaluated, truncated: false },
    parameters,
    failedGateIds,
    gate: {
      requestedAction: "read",
      decision: "proceed",
      enforcement: "advisory",
      exitCode: 0,
    },
    assessmentDigest: hashText(`manufactured-coverage-assessment:${digestSeed}`),
    reportDigest: hashText(`manufactured-coverage-report:${digestSeed}`),
  });
}

function coverageGateFact(coverage: AuditEvidenceCoverage): AuditEvidenceCoverageGateFact {
  return {
    workflow: coverage.workflow,
    coverage: coverage.coverage,
    verdict: coverage.verdict,
    action: coverage.action,
    reportDigest: coverage.reportDigest,
  };
}

class SyntheticRecorder {
  readonly session: SyntheticAuditSession;
  readonly #flow: AuditFlow;
  readonly #classification: ContextClassification;
  #identity: number;
  #time: number;
  #cause: string | null = null;

  constructor(
    seed: number,
    startedAt: string,
    flow: AuditFlow = "automatic-paste",
    classification: ContextClassification = "bug_fix",
  ) {
    this.#identity = seed * 10_000;
    this.#time = Date.parse(startedAt);
    this.#flow = flow;
    this.#classification = classification;
    this.session = {
      manifest: AuditManifestSchema.parse({
        kind: "context-overflow-session-audit", schemaVersion: 1,
        auditSessionId: this.id(), startedAt, appVersion: "0.3.0",
        host: seed % 4 === 0 ? "agency-copilot" : "copilot",
        platform: seed % 3 === 0 ? "linux" : "win32",
        runMode: "simulated-test", instrumentedFlows: [flow], capturePolicy: "local-metadata-v1",
      }),
      producerId: this.id(),
      events: [],
    };
    this.emit("producer.started", { appVersion: "0.3.0" }, null, null, 0);
    this.emit("session.started", {}, null, null, 1);
  }

  id(): string {
    this.#identity += 1;
    return `${this.#identity.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
  }

  emit<T extends AuditEventType>(
    eventType: T, payload: EventOf<T>["payload"], workflowId: string | null,
    operationId: string | null = null, elapsed = 150,
  ): AuditEvent {
    this.#time += elapsed;
    const time = new Date(this.#time).toISOString();
    const event = AuditEventSchema.parse({
      schemaVersion: 1, eventId: this.id(),
      auditSessionId: this.session.manifest.auditSessionId, producerInstanceId: this.session.producerId,
      producer: this.#flow === "automatic-paste" ? "extension" : "preview-server",
      sequence: this.session.events.length + 1, occurredAt: time, recordedAt: time,
      workflowId, operationId, causedByEventId: this.#cause, eventType, payload,
    });
    this.session.events.push(event);
    this.#cause = event.eventId;
    return event;
  }

  prepare(
    workflowId: string, originalTokens: number, preparedTokens: number,
    states: Partial<Record<RequirementId, EvidenceStatus>> = {},
    previous: PreparedFixture | null = null,
  ): PreparedFixture {
    const preparationId = this.id();
    const operation = this.id();
    const trigger = previous === null ? "initial" : "evidence-added";
    this.emit("preparation.started", {
      preparationId, previousPreparationId: previous?.snapshot.preparationId ?? null, trigger,
    }, workflowId, operation);
    const revision = (previous?.snapshot.revision ?? 0) + 1;
    const caseHandle = `blob:${hashText(`manufactured-audit-case:${preparationId}`)}`;
    const sourceCount = previous === null ? 1 : previous.snapshot.sourceCount + 1;
    const missingOrIncompleteEvidence = Object.entries(states).flatMap(([requirement, status]) =>
      status === undefined || status === "present" ? [] : [{
        findingId: `missing-${requirement}-${revision}`,
        detectorId: "CQ-06",
        requirement,
        status,
        description: `${status === "absent" ? "Missing" : "Incomplete"} evidence for ${requirement}.`,
        suggestedNextEvidence: [`Provide the ${requirement.replaceAll("-", " ")} evidence.`],
      }]);
    const contextAssessment = ContextAssessmentSchema.parse({
      schemaVersion: 1,
      classification: this.#classification,
      intentConfidence: 0.72 + (this.#identity % 25) / 100,
      reason: this.#classification === "ci_failure"
        ? "The captured evidence describes a continuous-integration failure."
        : "The captured task requests a durable bug fix.",
      tokens: {
        original: originalTokens,
        final: preparedTokens,
        reduced: Math.max(0, originalTokens - preparedTokens),
        reducedPercent: originalTokens === 0 ? 0 : Math.round(Math.max(0, originalTokens - preparedTokens) / originalTokens * 100),
      },
      signals: SIGNAL_IDS.map((id) => {
        const hit = id === "CQ-02" || id === "CQ-04" || (id === "CQ-03" && missingOrIncompleteEvidence.length > 0)
          || (id === "CQ-06" && missingOrIncompleteEvidence.length > 0);
        const outcome = hit ? "detected"
          : id === "CQ-05" ? "not-applicable"
            : id === "CQ-07" ? "not-evaluated" : "not-detected";
        return { id, hit, outcome };
      }),
      missingOrIncompleteEvidence,
    });
    const assessmentDigest = hashText(`manufactured-assessment:${preparationId}`);
    const projectionDigest = hashText(`manufactured-projection:${preparationId}`);
    const evidenceCoverage = syntheticEvidenceCoverage(
      this.#classification === "ci_failure" ? "ci-failure" : "bug-fix",
      states,
      preparationId,
    );
    const snapshot = PreparationSnapshotSchema.parse({
      preparationId, revision, previousPreparationId: previous?.snapshot.preparationId ?? null, trigger, caseHandle,
      sourceCount,
      contextAssessment: projectContextAssessment(contextAssessment),
      evidenceCoverage,
      pipeline: {
        assessmentDigest,
        projectionDigest,
        projectionKind: this.#flow === "automatic-paste" ? "automatic-conversation" : "configured-handoff",
        classifierVersion: "binary-workflow-rules-v2",
        analysisVersion: "analysis-v1",
        reductionPolicyVersion: "v1",
      },
    });
    const elapsed = 170 + this.#identity % 950;
    this.emit("preparation.completed", { snapshot, duration: { milliseconds: elapsed, unavailableReason: null } }, workflowId, operation, elapsed);
    const sourceId = `source-${revision}`;
    const binding = PipelineReviewBindingSchema.parse({
      schemaVersion: 2,
      anchorCaseHandle: previous?.binding.anchorCaseHandle ?? caseHandle,
      caseHandle,
      generation: this.id(),
      revision: revision * 2,
      packageDigest: hashText(`manufactured-package:${preparationId}`),
      payloadDigest: hashText(`manufactured-payload:${preparationId}`),
      anchorPreparation: previous?.binding.anchorPreparation ?? { revision: 1, digest: hashText("manufactured-anchor-epoch") },
      casePreparation: { revision: 1, digest: hashText(`manufactured-case-epoch:${preparationId}`) },
      pipeline: {
        assessment: { handle: `blob:${assessmentDigest}`, digest: assessmentDigest, schemaVersion: 1 },
        projection: {
          digest: projectionDigest,
          schemaVersion: 1,
          kind: snapshot.pipeline.projectionKind,
        },
        task: hashText(`manufactured-task:${workflowId}`),
        sources: [{ sourceId, hash: hashText(`manufactured-source:${preparationId}`) }],
        classification: {
          label: contextAssessment.classification,
          routing: contextAssessment.classification === "ci_failure" ? "ci-failure" : "bug-fix",
          classifierVersion: "binary-workflow-rules-v2",
        },
        policy: {
          classifierVersion: snapshot.pipeline.classifierVersion,
          analysisVersion: snapshot.pipeline.analysisVersion,
          reductionPolicyVersion: snapshot.pipeline.reductionPolicyVersion,
        },
        evidenceCoverage: {
          handle: `blob:${hashText(`manufactured-coverage-sidecar:${preparationId}`)}`,
          digest: hashText(`manufactured-coverage-sidecar-body:${preparationId}`),
          schemaVersion: 2,
          reportDigest: evidenceCoverage.reportDigest,
          deliveryDigest: hashText(`manufactured-coverage-delivery:${preparationId}`),
        },
      },
    });
    return {
      snapshot,
      binding,
    };
  }

  offer(workflowId: string, preparation: PreparedFixture): OfferedFixture {
    const offer = { id: this.id(), workflowId, preparation };
    this.emit("suggestion.presented", {
      suggestionId: offer.id, preparationId: preparation.snapshot.preparationId,
      surface: this.#flow === "automatic-paste" ? "automatic-canvas" : "configured-canvas",
      reviewedBinding: preparation.binding,
    }, workflowId);
    this.modelSelection(workflowId, preparation);
    return offer;
  }

  modelSelection(workflowId: string, preparation: PreparedFixture): void {
    const adviceId = this.id();
    const variant = this.#identity % 4;
    const unavailable = variant === 0;
    const recommend = !unavailable && variant !== 1;
    const currentModelId = unavailable ? null : "gpt-5.4-mini";
    const recommendedModelId = recommend ? "gpt-5.6-sol" : null;
    const selection = ModelSelectionResultSchema.parse({
      schemaVersion: 1,
      method: "post-context-model-selection-v1",
      promptOrigin: "suggested",
      binding: {
        promptDigest: preparation.snapshot.pipeline.projectionDigest,
        reviewGeneration: preparation.binding.generation,
        reviewRevision: preparation.binding.revision,
      },
      status: unavailable ? "unavailable" : "ready",
      action: unavailable || !recommend ? "keep-current" : "recommend-model",
      currentModelId,
      recommendedModelId,
      eligibleModelIds: unavailable ? [] : ["gpt-5.4-mini", "gpt-5.6-sol"],
      reasons: [unavailable
        ? "Model advice is unavailable. The context decision and current host model are unchanged."
        : recommend ? "A deeper-reasoning model is recommended for this assessed context."
          : "The current model remains suitable for this assessed context."],
      inputTokens: {
        count: preparation.snapshot.contextAssessment.tokens.final,
        tokenizer: utf8EstimateTokenizer.descriptor,
      },
      automaticRouting: false,
    });
    this.emit("model-selection.assessed", {
      preparationId: preparation.snapshot.preparationId,
      adviceId,
      selection: projectModelSelectionResult(selection),
    }, workflowId);
    if (!recommend) return;
    const decision = variant === 2 ? "accepted" : "rejected";
    this.emit("model-selection.decided", {
      preparationId: preparation.snapshot.preparationId,
      adviceId,
      choice: decision === "accepted" ? "accept" : "reject",
      decision,
      observedCurrentModelId: decision === "accepted" ? recommendedModelId : currentModelId,
    }, workflowId);
  }

  choose(offer: OfferedFixture, choice: "accepted" | "rejected" | "cancelled" = "accepted"): ChoiceFixture {
    const id = this.id();
    const automatic = this.#flow === "automatic-paste";
    this.emit("suggestion.decided", {
      suggestionId: offer.id, preparationId: offer.preparation.snapshot.preparationId,
      decisionId: id, choice, acceptanceKind: choice === "accepted" ? automatic ? "automatic-go-ahead" : "journal-approval" : null,
      nativeDecisionId: choice === "accepted" && !automatic ? this.id() : null,
      reviewedBinding: offer.preparation.binding,
    }, offer.workflowId, this.id(), 12_000 + this.#identity % 30_000);
    return { id, binding: { ...offer.preparation.binding, revision: offer.preparation.binding.revision + (automatic ? 0 : 2) } };
  }

  gate(offer: OfferedFixture, accepted: boolean): void {
    const coverage = offer.preparation.snapshot.evidenceCoverage;
    const verdict = coverage?.verdict ?? "sufficient";
    const permission = !accepted || verdict === "insufficient" || verdict === "invalid" ? "deny"
      : verdict === "partial" || offer.preparation.snapshot.contextAssessment.missingOrIncompleteEvidence.length > 0
        ? "caution" : "allow";
    const reasonCodes = permission === "allow" ? []
      : accepted ? ["evidence-gap" as const]
        : verdict === "sufficient" ? ["awaiting-decision" as const]
          : ["awaiting-decision" as const, "evidence-gap" as const];
    this.emit("gate.evaluated", {
      preparationId: offer.preparation.snapshot.preparationId,
      policy: this.#flow === "automatic-paste" ? "automatic-write-gate" : "configured-write-gate",
      requestedAction: "write", effectivePermission: permission,
      authorizationKind: permission === "deny" ? "none"
        : this.#flow === "automatic-paste" ? "automatic-go-ahead" : "journal-approval",
      reasonCodes,
      evidenceCoverage: coverage === null ? null : coverageGateFact(coverage),
    }, offer.workflowId, this.id());
  }

  submit(offer: OfferedFixture, decision: ChoiceFixture, outcome: "completed" | "failed" | "unknown" = "completed"): void {
    const attemptId = this.id();
    const operation = this.id();
    this.emit("submission.started", {
      attemptId, suggestionId: offer.id, preparationId: offer.preparation.snapshot.preparationId,
      decisionId: decision.id, authorizedBinding: decision.binding,
      destination: this.#flow === "automatic-paste" ? "current-session" : "isolated-session",
      emittedPayloadDigest: offer.preparation.snapshot.pipeline.projectionDigest,
      emittedPayloadTokens: { count: offer.preparation.snapshot.contextAssessment.tokens.final + 96, tokenizer: TOKENIZER },
    }, offer.workflowId, operation);
    const elapsed = 80 + this.#identity % 350;
    this.emit("submission.finished", {
      attemptId, outcome: outcome === "unknown" ? "failed" : outcome,
      deliveryState: outcome === "completed" ? "submitted" : outcome === "unknown" ? "unknown" : "not-submitted",
      reasonCode: outcome === "completed" ? null : outcome === "unknown" ? "timeout" : "provider-unavailable",
      duration: { milliseconds: elapsed, unavailableReason: null },
    }, offer.workflowId, operation, elapsed);
  }

  update(offer: OfferedFixture, original: number, prepared: number): PreparedFixture {
    this.emit("suggestion.invalidated", { suggestionId: offer.id, reason: "evidence-changed" }, offer.workflowId, this.id(), 15_000);
    const next = this.prepare(offer.workflowId, original, prepared, { "implicated-source": "partial" }, offer.preparation);
    this.emit("evidence.updated", {
      previousPreparationId: offer.preparation.snapshot.preparationId, newPreparationId: next.snapshot.preparationId,
      change: "sources-added", addedSourceCount: 1, restoredOmissionCount: 0,
    }, offer.workflowId, this.id());
    return next;
  }

  close(): void {
    this.emit("session.ended", { reason: "host-closed" }, null);
    this.emit("producer.stopped", { reason: "normal" }, null, null, 1);
  }
}

export function createWorkedExampleAudit(): SyntheticAuditSession {
  const recorder = new SyntheticRecorder(1, REFERENCE_DATE);
  const firstWorkflow = recorder.id();
  const first = recorder.offer(firstWorkflow, recorder.prepare(firstWorkflow, 10_000, 2_000));
  recorder.gate(first, false);
  const accepted = recorder.choose(first);
  recorder.gate(first, true);
  recorder.submit(first, accepted);

  const workflow = recorder.id();
  const incomplete = recorder.offer(workflow, recorder.prepare(workflow, 6_000, 1_500, { "causal-chain": "absent", "implicated-source": "absent" }));
  recorder.gate(incomplete, false);
  const updated = recorder.update(incomplete, 8_000, 2_400);
  const next = recorder.offer(workflow, updated);
  const choice = recorder.choose(next);
  recorder.gate(next, true);
  recorder.submit(next, choice, "failed");
  const retry = recorder.offer(workflow, updated);
  recorder.submit(retry, recorder.choose(retry));

  const cancelledWorkflow = recorder.id();
  recorder.choose(recorder.offer(cancelledWorkflow, recorder.prepare(cancelledWorkflow, 4_000, 1_000)), "cancelled");
  recorder.close();
  return recorder.session;
}

export function createDemoAuditSessions(): SyntheticAuditSession[] {
  const result = [createWorkedExampleAudit()];
  for (let index = 2; index <= 15; index += 1) {
    const manual = index % 4 === 0;
    const daysAgo = Math.floor((index - 2) / 2);
    const startedAt = new Date(Date.parse(REFERENCE_DATE) - daysAgo * 86_400_000 + (index % 2) * 3_600_000).toISOString();
    const recorder = new SyntheticRecorder(
      index,
      startedAt,
      manual ? "configured-review" : "automatic-paste",
      index % 3 === 0 ? "ci_failure" : "bug_fix",
    );
    const count = index % 3 === 0 ? 3 : 2;
    for (let slot = 0; slot < count; slot += 1) {
      const workflow = recorder.id();
      const original = 5_200 + (index * 1_733 + slot * 2_009) % 28_000;
      const reduced = Math.round(original * (0.12 + ((index + slot) % 5) * 0.065));
      const incomplete = (index + slot) % 4 === 1;
      const preparation = recorder.prepare(workflow, original, reduced, incomplete ? { "causal-chain": "absent", "implicated-source": "absent" } : {});
      let offer = recorder.offer(workflow, preparation);
      recorder.gate(offer, false);
      if (index === 2 && slot === 1) continue;
      if (manual && slot === 1) {
        recorder.choose(offer, "rejected");
        continue;
      }
      if ((index + slot) % 7 === 0) {
        recorder.choose(offer, "cancelled");
        continue;
      }
      if (incomplete) offer = recorder.offer(workflow, recorder.update(offer, original + 1_600, reduced + 360));
      const decision = recorder.choose(offer);
      recorder.gate(offer, true);
      recorder.submit(offer, decision, index === 5 && slot === 0 ? "unknown" : "completed");
    }
    if (index === 6) recorder.emit("audit.gap", { reason: "write-failed", lostEventCount: null }, null);
    if (index !== 2) recorder.close();
    result.push(recorder.session);
  }
  return result;
}

export function syntheticDataset(sessions: readonly SyntheticAuditSession[], observedAt = "2026-09-16T12:00:00.000Z"): AuditDataset {
  return {
    observedAt, issues: [],
    sessions: sessions.map((session) => ({
      id: session.manifest.auditSessionId, manifest: session.manifest,
      events: session.events.map((event) => AuditEventSchema.parse(event)), issues: [],
      totalRecords: session.events.length, validRecords: session.events.length, duplicateEvents: 0,
      excludedWorkflowIds: [], excludeAllWorkflows: false,
    })),
  };
}

export async function writeDemoAudit(directory: string, sessions: readonly SyntheticAuditSession[] = createDemoAuditSessions()): Promise<void> {
  if (!isAbsolute(directory)) throw new AuditError("unsafe-audit-path", "Select an absolute destination for manufactured audit fixtures.");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const root = await LocalFileScope.open(directory);
  if ((await readdir(root.directory)).length !== 0) {
    throw new AuditError("invalid-audit", "The fixture destination must be empty. Existing audit records are never replaced.");
  }
  await mkdir(join(root.directory, "sessions"), { mode: 0o700 });
  for (const session of sessions) {
    const manifest = AuditManifestSchema.parse(session.manifest);
    if (manifest.runMode !== "simulated-test") throw new AuditError("invalid-audit", "Manufactured fixtures must remain explicitly simulated.");
    const target = join(root.directory, "sessions", `${manifest.auditSessionId}.session`);
    await mkdir(target, { mode: 0o700 });
    await mkdir(join(target, "events"), { mode: 0o700 });
    await writeFile(join(target, "session.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await writeFile(join(target, "events", `${session.producerId}.jsonl`),
      `${session.events.map((event) => JSON.stringify(AuditEventSchema.parse(event))).join("\n")}\n`,
      { flag: "wx", mode: 0o600 });
  }
  await root.check();
}
