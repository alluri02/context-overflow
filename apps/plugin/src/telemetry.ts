import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { countTokens, hashText, utf8EstimateTokenizer } from "@context-overflow/core";
import {
  LocalAuditWriter,
  ReasonCodeSchema,
  createPreparationSnapshot,
  projectEvidenceCoverageGateFact,
  projectModelSelectionResult,
  readAuditDirectory,
} from "@context-overflow/observability";
import type { AuditEvent, AuditEvidenceCoverageGateFact, AuditManifest } from "@context-overflow/observability";
import type { ModelReviewView } from "@context-overflow/model-selection";
import { PipelineReviewBindingSchema } from "@context-overflow/review";
import type { EvidenceCoverageReceipt, ValidatedReview } from "@context-overflow/review";

interface ActiveAudit {
  workflowId: string;
  preparationId: string;
  revision: number;
  previousPreparationId: string | null;
  trigger: "initial" | "evidence-added" | "omission-restored" | "reprepared";
  preparationOperationId: string;
  preparationStartedEventId: string;
  preparationCompletedEventId: string | null;
  suggestionId: string | null;
  presentedEventId: string | null;
  invalidatedEventId: string | null;
  decisionId: string | null;
  decisionEventId: string | null;
  attemptId: string | null;
  submissionOperationId: string | null;
  submissionStartedEventId: string | null;
}

const AuditSidecarSchema = z.strictObject({
  schemaVersion: z.literal(1),
  auditRoot: z.string().min(1),
  auditSessionId: z.uuid(),
  startedAt: z.iso.datetime(),
  appVersion: z.string().min(1),
  host: z.enum(["copilot", "agency-copilot"]),
});
type AuditSidecar = z.infer<typeof AuditSidecarSchema>;

export interface AutomaticPasteAuditOptions {
  auditRoot: string;
  workflowRoot: string;
  appVersion: string;
  host: "copilot" | "agency-copilot";
  onError?: (code: string) => void;
}

function reconstruct(events: readonly AuditEvent[]): {
  current: ActiveAudit | null;
  previous: ActiveAudit | null;
  modelAdviceEvents: Map<string, string>;
} {
  let current: ActiveAudit | null = null;
  let previous: ActiveAudit | null = null;
  const modelAdviceEvents = new Map<string, string>();
  for (const event of [...events].sort((left, right) =>
    Date.parse(left.recordedAt) - Date.parse(right.recordedAt)
    || left.producerInstanceId.localeCompare(right.producerInstanceId)
    || left.sequence - right.sequence)) {
    if (event.eventType === "preparation.started" && event.workflowId !== null && event.operationId !== null) {
      const previousRevision: number = current === null ? 0 : current.revision;
      previous = current;
      current = {
        workflowId: event.workflowId,
        preparationId: event.payload.preparationId,
        revision: event.payload.previousPreparationId === null ? 1 : previousRevision + 1,
        previousPreparationId: event.payload.previousPreparationId,
        trigger: event.payload.trigger,
        preparationOperationId: event.operationId,
        preparationStartedEventId: event.eventId,
        preparationCompletedEventId: null,
        suggestionId: null,
        presentedEventId: null,
        invalidatedEventId: null,
        decisionId: null,
        decisionEventId: null,
        attemptId: null,
        submissionOperationId: null,
        submissionStartedEventId: null,
      };
    } else if (event.eventType === "preparation.completed" && current?.preparationId === event.payload.snapshot.preparationId) {
      current.revision = event.payload.snapshot.revision;
      current.preparationCompletedEventId = event.eventId;
      previous = null;
    } else if (event.eventType === "operation.failed" && current?.preparationId === event.payload.preparationId) {
      current = previous;
      previous = null;
    } else if (event.eventType === "suggestion.presented" && current?.preparationId === event.payload.preparationId) {
      current.suggestionId = event.payload.suggestionId;
      current.presentedEventId = event.eventId;
      current.invalidatedEventId = null;
      current.decisionId = null;
      current.decisionEventId = null;
    } else if (event.eventType === "suggestion.invalidated" && current?.suggestionId === event.payload.suggestionId) {
      current.invalidatedEventId = event.eventId;
    } else if (event.eventType === "suggestion.decided" && current?.suggestionId === event.payload.suggestionId) {
      current.decisionId = event.payload.decisionId;
      current.decisionEventId = event.eventId;
    } else if (event.eventType === "submission.started" && current?.preparationId === event.payload.preparationId) {
      current.attemptId = event.payload.attemptId;
      current.submissionOperationId = event.operationId;
      current.submissionStartedEventId = event.eventId;
    } else if (event.eventType === "submission.finished" && current?.attemptId === event.payload.attemptId) {
      current.attemptId = null;
      current.submissionOperationId = null;
      current.submissionStartedEventId = null;
      if (event.payload.deliveryState === "not-submitted") {
        current.suggestionId = null;
        current.presentedEventId = null;
        current.invalidatedEventId = null;
        current.decisionId = null;
        current.decisionEventId = null;
      }
    } else if (event.eventType === "model-selection.assessed") {
      modelAdviceEvents.set(event.payload.adviceId, event.eventId);
    }
  }
  if (current?.preparationCompletedEventId === null) {
    current = previous;
    previous = null;
  }
  return { current, previous, modelAdviceEvents };
}

function isCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

type ReasonCode = z.infer<typeof ReasonCodeSchema>;

// Guard violations are programming-state errors raised inside a record operation.
// They signal a misuse of the recorder, not a lost audit write, so they must not
// permanently disable telemetry or fabricate an audit.gap.
class TelemetryGuardError extends Error {
  override readonly name = "TelemetryGuardError";
}

const REASON_BY_CODE: Readonly<Record<string, ReasonCode>> = {
  // Review lifecycle.
  "stale-review": "stale-review",
  "not-approved": "not-approved",
  "unsafe-readiness": "evidence-gap",
  "missing-review": "invalid-contract",
  "invalid-review": "invalid-contract",
  // Contract and configuration.
  "invalid-request": "invalid-contract",
  "invalid-config": "invalid-contract",
  "invalid-contract": "invalid-contract",
  "configuration-required": "invalid-contract",
  "response-limit": "input-limit",
  // Intake input.
  "invalid-input": "ambiguous-input",
  "malformed-input": "ambiguous-input",
  "unsupported-input": "ambiguous-input",
  "unreadable-input": "ambiguous-input",
  "duplicate-source-id": "ambiguous-input",
  "duplicate-stdin": "ambiguous-input",
  "empty-input": "truncated-input",
  "missing-input": "truncated-input",
  // Size and count limits.
  "source-count-limit": "input-limit",
  "source-limit": "input-limit",
  "total-limit": "input-limit",
  "line-limit": "input-limit",
  "transformation-limit": "input-limit",
  "payload-limit": "input-limit",
  "span-limit": "input-limit",
  "content-limit": "input-limit",
  "warning-limit": "input-limit",
  // Integrity and provenance.
  "invalid-root": "integrity-failure",
  "invalid-package": "integrity-failure",
  "case-mismatch": "integrity-failure",
  "evidence-coverage": "integrity-failure",
  "source-coverage": "integrity-failure",
  "stored-content": "integrity-failure",
  "transformation-provenance": "integrity-failure",
  "unsupported-tokenizer": "integrity-failure",
  "unknown-retrieval": "integrity-failure",
  "digest-mismatch": "integrity-failure",
  "evidence-mismatch": "integrity-failure",
  // Trusted store.
  "invalid-handle": "store-failure",
  "unsafe-path": "store-failure",
  "unsafe-source-scope": "store-failure",
  "unsafe-store-location": "store-failure",
  "missing-record": "store-failure",
  "corrupt-record": "store-failure",
  "record-limit": "store-failure",
  "write-conflict": "store-failure",
  "store-io": "store-failure",
  // Control flow.
  "cancelled": "cancelled",
  "timeout": "timeout",
  "busy": "busy",
};

function reasonCodeFor(error: unknown): ReasonCode {
  if (error instanceof Error) {
    if (error.name === "AbortError") return "cancelled";
    if (error.name === "TimeoutError") return "timeout";
    if ("code" in error && typeof error.code === "string") {
      const mapped = REASON_BY_CODE[error.code];
      if (mapped !== undefined) return mapped;
    }
  }
  return "unexpected-error";
}

function gateReasonCodes(
  decision: "allow" | "caution" | "deny",
  verdict: "invalid" | "insufficient" | "partial" | "sufficient",
  readiness: "unvalidated" | "ready" | "needs-evidence" | "blocked",
  awaitingDecision: boolean,
): ReasonCode[] {
  if (decision === "allow") return [];
  const reasons: ReasonCode[] = [];
  if (awaitingDecision) reasons.push("awaiting-decision");
  if (verdict !== "sufficient") reasons.push("evidence-gap");
  if (readiness === "blocked") reasons.push("integrity-failure");
  else if (readiness === "needs-evidence") reasons.push("evidence-gap");
  if (reasons.length === 0) reasons.push("evidence-gap");
  return [...new Set(reasons)];
}

function duration(milliseconds: number | null) {
  return milliseconds === null
    ? { milliseconds: null, unavailableReason: "interrupted" } as const
    : { milliseconds: Math.max(0, milliseconds), unavailableReason: null } as const;
}

function report(onError: (code: string) => void, code: string): void {
  try {
    onError(code);
  } catch {
    // Optional diagnostics must never affect plugin behavior.
  }
}

export class AutomaticPasteAuditRecorder {
  readonly #writer: LocalAuditWriter;
  readonly #onError: (code: string) => void;
  #current: ActiveAudit | null;
  #previous: ActiveAudit | null = null;
  readonly #modelAdviceEvents: Map<string, string>;
  #disabled = false;

  private constructor(
    writer: LocalAuditWriter,
    state: {
      current: ActiveAudit | null;
      previous: ActiveAudit | null;
      modelAdviceEvents: Map<string, string>;
    },
    onError: (code: string) => void,
  ) {
    this.#writer = writer;
    this.#current = state.current;
    this.#previous = state.previous;
    this.#modelAdviceEvents = state.modelAdviceEvents;
    this.#onError = onError;
  }

  static async open(options: AutomaticPasteAuditOptions): Promise<AutomaticPasteAuditRecorder> {
    if (!isAbsolute(options.auditRoot)) {
      throw new Error("Automatic paste telemetry requires an absolute audit root.");
    }
    const auditRoot = resolve(options.auditRoot);
    const workflowRoot = resolve(options.workflowRoot);
    await mkdir(workflowRoot, { recursive: true, mode: 0o700 });
    const sidecarPath = join(workflowRoot, "audit-state.json");
    let stored: AuditSidecar | null = null;
    try {
      stored = AuditSidecarSchema.parse(JSON.parse(await readFile(sidecarPath, "utf8")));
    } catch (error) {
      if (!isCode(error, "ENOENT")) throw error;
    }
    const state = stored !== null
      && stored.auditRoot === auditRoot
      && stored.appVersion === options.appVersion
      && stored.host === options.host
      ? stored
      : AuditSidecarSchema.parse({
          schemaVersion: 1,
          auditRoot,
          auditSessionId: randomUUID(),
          startedAt: new Date().toISOString(),
          appVersion: options.appVersion,
          host: options.host,
        });
    if (stored === null || stored.auditSessionId !== state.auditSessionId) {
      const temporary = `${sidecarPath}.${process.pid}.tmp`;
      await writeFile(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
      await rename(temporary, sidecarPath);
    }
    const manifest: AuditManifest = {
      kind: "context-overflow-session-audit",
      schemaVersion: 1,
      auditSessionId: state.auditSessionId,
      startedAt: state.startedAt,
      appVersion: state.appVersion,
      host: state.host,
      platform: process.platform === "win32" ? "win32" : process.platform === "linux" ? "linux" : "unknown",
      runMode: "interactive",
      instrumentedFlows: ["automatic-paste"],
      capturePolicy: "local-metadata-v1",
    };
    const writer = await LocalAuditWriter.open({ auditRoot, manifest, producer: "extension" });
    const dataset = await readAuditDirectory(auditRoot);
    const recovered = reconstruct(dataset.sessions.find((session) => session.id === state.auditSessionId)?.events ?? []);
    return new AutomaticPasteAuditRecorder(writer, recovered, options.onError ?? (() => undefined));
  }

  async #record(operation: () => Promise<void>): Promise<void> {
    if (this.#disabled) return;
    try {
      await operation();
    } catch (error) {
      if (error instanceof TelemetryGuardError) {
        report(this.#onError, "audit-guard-violation");
        return;
      }
      this.#disabled = true;
      report(this.#onError, "audit-write-failed");
      await this.#recordGap();
    }
  }

  async #recordGap(): Promise<void> {
    // Best-effort loss marker. It writes directly through the writer rather than
    // via #record so a failing gap emit cannot re-enter and recurse.
    try {
      await this.#writer.emit("audit.gap", { reason: "write-failed", lostEventCount: null });
    } catch {
      // The producer stream may already be unusable; the loss stays unrecorded.
    }
  }

  async preparationStarted(trigger: "initial" | "evidence-added" | "omission-restored" | "reprepared"): Promise<void> {
    await this.#record(async () => {
      const previous = this.#current;
      const initial = trigger === "initial";
      if (!initial && previous === null) throw new TelemetryGuardError("A revised audit preparation requires a previous preparation.");
      const current: ActiveAudit = {
        workflowId: initial ? randomUUID() : previous!.workflowId,
        preparationId: randomUUID(),
        revision: initial ? 1 : previous!.revision + 1,
        previousPreparationId: initial ? null : previous!.preparationId,
        trigger,
        preparationOperationId: randomUUID(),
        preparationStartedEventId: randomUUID(),
        preparationCompletedEventId: null,
        suggestionId: null,
        presentedEventId: null,
        invalidatedEventId: null,
        decisionId: null,
        decisionEventId: null,
        attemptId: null,
        submissionOperationId: null,
        submissionStartedEventId: null,
      };
      const event = await this.#writer.emit("preparation.started", {
        preparationId: current.preparationId,
        previousPreparationId: current.previousPreparationId,
        trigger,
      }, {
        workflowId: current.workflowId,
        operationId: current.preparationOperationId,
      });
      current.preparationStartedEventId = event.eventId;
      this.#previous = previous;
      this.#current = current;
    });
  }

  async preparationCompleted(review: ValidatedReview, elapsedMs: number): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current === null) throw new TelemetryGuardError("No audit preparation is active.");
      const previous = this.#previous;
      if (previous !== null && previous.suggestionId !== null
        && previous.presentedEventId !== null && previous.invalidatedEventId === null) {
        const invalidated = await this.#writer.emit("suggestion.invalidated", {
          suggestionId: previous.suggestionId,
          reason: current.trigger === "evidence-added" ? "evidence-changed"
            : current.trigger === "omission-restored" ? "replaced" : "reprepared",
        }, {
          workflowId: previous.workflowId,
          causedByEventId: previous.decisionEventId ?? previous.presentedEventId,
        });
        previous.invalidatedEventId = invalidated.eventId;
      }
      const snapshot = createPreparationSnapshot({
        review,
        preparationId: current.preparationId,
        revision: current.revision,
        previousPreparationId: current.previousPreparationId,
        trigger: current.trigger,
      });
      const event = await this.#writer.emit("preparation.completed", {
        snapshot,
        duration: duration(elapsedMs),
      }, {
        workflowId: current.workflowId,
        operationId: current.preparationOperationId,
        causedByEventId: current.preparationStartedEventId,
      });
      this.#current = { ...current, preparationCompletedEventId: event.eventId };
      this.#previous = null;
    });
  }

  async preparationFailed(elapsedMs: number, cause?: unknown): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current === null) return;
      await this.#writer.emit("operation.failed", {
        operation: "prepare",
        preparationId: current.preparationId,
        reasonCode: reasonCodeFor(cause),
        duration: duration(elapsedMs),
      }, {
        workflowId: current.workflowId,
        operationId: current.preparationOperationId,
        causedByEventId: current.preparationStartedEventId,
      });
      this.#current = this.#previous;
      this.#previous = null;
    });
  }

  async evidenceUpdated(change: "sources-added" | "omission-restored" | "reprepared", addedSourceCount = 0): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current === null || current.previousPreparationId === null || current.preparationCompletedEventId === null) return;
      await this.#writer.emit("evidence.updated", {
        previousPreparationId: current.previousPreparationId,
        newPreparationId: current.preparationId,
        change,
        addedSourceCount,
        restoredOmissionCount: change === "omission-restored" ? 1 : 0,
      }, {
        workflowId: current.workflowId,
        causedByEventId: current.preparationCompletedEventId,
      });
    });
  }

  async invalidate(reason: "evidence-changed" | "reprepared" | "review-reopened" | "revoked" | "replaced" | "validation-failed"): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current === null || current.suggestionId === null || current.presentedEventId === null || current.invalidatedEventId !== null) return;
      const event = await this.#writer.emit("suggestion.invalidated", {
        suggestionId: current.suggestionId,
        reason,
      }, {
        workflowId: current.workflowId,
        causedByEventId: current.presentedEventId,
      });
      this.#current = { ...current, invalidatedEventId: event.eventId };
    });
  }

  async presented(review: ValidatedReview): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current === null || current.preparationCompletedEventId === null || current.presentedEventId !== null) return;
      const binding = PipelineReviewBindingSchema.parse(review.binding);
      const suggestionId = current.suggestionId ?? randomUUID();
      const event = await this.#writer.emit("suggestion.presented", {
        suggestionId,
        preparationId: current.preparationId,
        surface: "automatic-canvas",
        reviewedBinding: binding,
      }, {
        workflowId: current.workflowId,
        causedByEventId: current.preparationCompletedEventId,
      });
      this.#current = { ...current, suggestionId, presentedEventId: event.eventId };
    });
  }

  async decided(choice: "accepted" | "rejected" | "cancelled", review: ValidatedReview): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current === null || current.suggestionId === null || current.presentedEventId === null || current.decisionEventId !== null) return;
      const binding = PipelineReviewBindingSchema.parse(review.binding);
      const decisionId = randomUUID();
      const event = await this.#writer.emit("suggestion.decided", {
        suggestionId: current.suggestionId,
        preparationId: current.preparationId,
        decisionId,
        choice,
        acceptanceKind: choice === "accepted" ? "automatic-go-ahead" : null,
        nativeDecisionId: null,
        reviewedBinding: binding,
      }, {
        workflowId: current.workflowId,
        causedByEventId: current.presentedEventId,
      });
      this.#current = { ...current, decisionId, decisionEventId: event.eventId };
    });
  }

  async gate(
    decision: "allow" | "caution" | "deny",
    verdict: "invalid" | "insufficient" | "partial" | "sufficient",
    readiness: "unvalidated" | "ready" | "needs-evidence" | "blocked",
    awaitingDecision = false,
    coverage?: EvidenceCoverageReceipt,
  ): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current === null) return;
      let evidenceCoverage: AuditEvidenceCoverageGateFact | null = null;
      if (coverage !== undefined) {
        const fact = projectEvidenceCoverageGateFact(coverage);
        // The gate is only explained by the score it actually enforced.
        if (fact.verdict !== verdict) {
          throw new TelemetryGuardError("The gated verdict does not match its Evidence Coverage report.");
        }
        evidenceCoverage = fact;
      }
      await this.#writer.emit("gate.evaluated", {
        preparationId: current.preparationId,
        policy: "automatic-write-gate",
        requestedAction: "write",
        effectivePermission: decision,
        authorizationKind: decision === "deny" ? "none" : "automatic-go-ahead",
        reasonCodes: gateReasonCodes(decision, verdict, readiness, awaitingDecision),
        evidenceCoverage,
      }, {
        workflowId: current.workflowId,
        causedByEventId: current.decisionEventId ?? current.presentedEventId ?? current.preparationCompletedEventId,
      });
    });
  }

  async modelSelectionAssessed(view: ModelReviewView): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current?.preparationCompletedEventId === null || current === null) return;
      const event = await this.#writer.emit("model-selection.assessed", {
        preparationId: current.preparationId,
        adviceId: view.adviceId,
        selection: projectModelSelectionResult(view.result),
      }, {
        workflowId: current.workflowId,
        causedByEventId: current.presentedEventId ?? current.preparationCompletedEventId,
      });
      this.#modelAdviceEvents.set(view.adviceId, event.eventId);
    });
  }

  async modelSelectionDecided(view: ModelReviewView, choice: "accept" | "reject"): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      const assessedEventId = this.#modelAdviceEvents.get(view.adviceId);
      if (current === null || assessedEventId === undefined) return;
      const decision = view.decision === "accepted" || view.decision === "rejected" || view.decision === "unconfirmed"
        ? view.decision : "unavailable";
      await this.#writer.emit("model-selection.decided", {
        preparationId: current.preparationId,
        adviceId: view.adviceId,
        choice,
        decision,
        observedCurrentModelId: view.observedCurrentModelId,
      }, {
        workflowId: current.workflowId,
        causedByEventId: assessedEventId,
      });
    });
  }

  async submissionStarted(review: ValidatedReview, emittedPrompt: string): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current === null || current.suggestionId === null || current.decisionId === null || current.decisionEventId === null) return;
      const binding = PipelineReviewBindingSchema.parse(review.binding);
      const attemptId = randomUUID();
      const operationId = randomUUID();
      const event = await this.#writer.emit("submission.started", {
        attemptId,
        suggestionId: current.suggestionId,
        preparationId: current.preparationId,
        decisionId: current.decisionId,
        authorizedBinding: binding,
        destination: "current-session",
        emittedPayloadDigest: hashText(emittedPrompt),
        emittedPayloadTokens: {
          count: countTokens(emittedPrompt, utf8EstimateTokenizer).count,
          tokenizer: { name: "utf8-bytes-div-4", version: "1", method: "estimate" },
        },
      }, {
        workflowId: current.workflowId,
        operationId,
        causedByEventId: current.decisionEventId,
      });
      this.#current = {
        ...current,
        attemptId,
        submissionOperationId: operationId,
        submissionStartedEventId: event.eventId,
      };
    });
  }

  async submissionFinished(outcome: "submitted" | "not-submitted", elapsedMs: number | null, cause?: unknown): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current === null || current.attemptId === null || current.submissionOperationId === null || current.submissionStartedEventId === null) return;
      await this.#writer.emit("submission.finished", {
        attemptId: current.attemptId,
        outcome: outcome === "submitted" ? "completed" : "failed",
        deliveryState: outcome,
        reasonCode: outcome === "submitted" ? null : reasonCodeFor(cause),
        duration: duration(elapsedMs),
      }, {
        workflowId: current.workflowId,
        operationId: current.submissionOperationId,
        causedByEventId: current.submissionStartedEventId,
      });
      this.#current = {
        ...current,
        attemptId: null,
        submissionOperationId: null,
        submissionStartedEventId: null,
      };
    });
  }

  async reoffer(): Promise<void> {
    await this.#record(async () => {
      const current = this.#current;
      if (current === null) return;
      this.#current = {
        ...current,
        suggestionId: null,
        presentedEventId: null,
        invalidatedEventId: null,
        decisionId: null,
        decisionEventId: null,
        attemptId: null,
        submissionOperationId: null,
        submissionStartedEventId: null,
      };
    });
  }

  async close(endSession = false): Promise<void> {
    try {
      if (endSession && !this.#disabled) {
        await this.#writer.emit("session.ended", { reason: "host-closed" });
      }
      await this.#writer.close("process-stopping");
    } catch {
      report(this.#onError, "audit-write-failed");
    } finally {
      this.#disabled = true;
    }
  }
}

export async function openAutomaticPasteAudit(
  options: AutomaticPasteAuditOptions,
): Promise<AutomaticPasteAuditRecorder | null> {
  try {
    return await AutomaticPasteAuditRecorder.open(options);
  } catch {
    if (options.onError !== undefined) report(options.onError, "audit-unavailable");
    return null;
  }
}
