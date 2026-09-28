import type { AuditEvent } from "./contracts.js";
import type { AuditTimelineEvent } from "./dashboard.js";

const words = (value: string): string => value.replace(/[-_]/g, " ");
const count = (value: number): string => value.toLocaleString("en-US");

export function timelineEvent(event: AuditEvent): AuditTimelineEvent {
  const result: AuditTimelineEvent = {
    id: event.eventId, type: event.eventType, timestamp: event.occurredAt, producer: event.producer,
    workflowId: event.workflowId, preparationId: null, suggestionId: null, attemptId: null,
    title: "", description: "", tone: "neutral", details: [],
  };
  switch (event.eventType) {
    case "producer.started":
      result.title = "Recorder connected";
      result.description = `${words(event.producer)} joined this recording.`;
      result.details = [{ label: "Build", value: event.payload.appVersion }];
      break;
    case "producer.stopped":
      result.title = "Recorder stopped";
      result.description = `Observed ${words(event.payload.reason)} shutdown.`;
      break;
    case "session.started":
      result.title = "Session recording started";
      result.description = "A local metadata audit was opened. Source content is not recorded here.";
      break;
    case "session.ended":
      result.title = "Session recording ended";
      result.description = `Recording ended because the ${words(event.payload.reason)}. This is not a task-success judgment.`;
      break;
    case "preparation.started":
      result.title = "Preparing evidence";
      result.preparationId = event.payload.preparationId;
      result.description = `Started an explicit ${words(event.payload.trigger)} preparation.`;
      break;
    case "preparation.completed": {
      const snapshot = event.payload.snapshot;
      const assessment = snapshot.contextAssessment;
      const coverage = snapshot.evidenceCoverage;
      result.title = "Context assessed";
      result.tone = assessment.missingOrIncompleteEvidence.length === 0 ? "positive" : "warning";
      result.preparationId = snapshot.preparationId;
      result.description = `${count(assessment.tokens.original)} to ${count(assessment.tokens.final)} estimated tokens for ${words(assessment.classification)}.`;
      result.details = [
        { label: "Revision", value: String(snapshot.revision) },
        { label: "Reduction", value: `${assessment.tokens.reducedPercent}%` },
        { label: "Intent confidence", value: `${(assessment.intentConfidence * 100).toFixed(0)}%` },
        { label: "CQ signals hit", value: `${assessment.signals.filter((signal) => signal.hit).length}/7` },
        { label: "Missing/incomplete", value: count(assessment.missingOrIncompleteEvidence.length) },
        {
          label: "Evidence Coverage",
          value: coverage === null ? "Not recorded"
            : coverage.coverage === null ? `Invalid (${words(coverage.workflow)})`
              : `${coverage.coverage}% ${coverage.verdict} (${words(coverage.workflow)})`,
        },
        ...(coverage === null ? [] : [{
          label: "Coverage parameters met",
          value: `${coverage.parameters.filter(({ status }) => status === "satisfied").length}/${coverage.parameters.filter(({ status }) => status !== "not-applicable").length}`,
        }, {
          label: "Failed mandatory gates",
          value: coverage.failedGateIds.length === 0 ? "None" : coverage.failedGateIds.map(words).join(", "),
        }]),
        { label: "Duration", value: event.payload.duration.milliseconds === null ? "Unavailable" : `${event.payload.duration.milliseconds.toFixed(0)} ms` },
      ];
      break;
    }
    case "operation.failed":
      result.title = `${words(event.payload.operation)} did not complete`;
      result.tone = event.payload.reasonCode === "cancelled" ? "warning" : "negative";
      result.preparationId = event.payload.preparationId;
      result.description = words(event.payload.reasonCode);
      break;
    case "suggestion.presented":
      result.title = "Suggestion shown";
      result.suggestionId = event.payload.suggestionId;
      result.preparationId = event.payload.preparationId;
      result.description = `The exact prepared offer was rendered in the ${words(event.payload.surface)}.`;
      result.details = [{ label: "Reviewed revision", value: String(event.payload.reviewedBinding.revision) }];
      break;
    case "suggestion.decided":
      result.title = event.payload.choice === "accepted" ? "User accepted the suggestion"
        : event.payload.choice === "rejected" ? "User rejected the suggestion" : "User cancelled the offer";
      result.tone = event.payload.choice === "accepted" ? "positive" : "warning";
      result.suggestionId = event.payload.suggestionId;
      result.preparationId = event.payload.preparationId;
      result.description = event.payload.choice === "accepted"
        ? `${words(event.payload.acceptanceKind ?? "accepted")} was committed. Submission is a separate observation.`
        : "This choice is not counted as acceptance or a successful submission.";
      result.details = [{ label: "Decision", value: event.payload.decisionId.slice(0, 8) }];
      break;
    case "suggestion.invalidated":
      result.title = "Previous offer invalidated";
      result.suggestionId = event.payload.suggestionId;
      result.tone = "warning";
      result.description = `${words(event.payload.reason)}. Any historical human choice remains on the record.`;
      break;
    case "evidence.updated":
      result.title = "Evidence updated";
      result.tone = "positive";
      result.preparationId = event.payload.newPreparationId;
      result.description = event.payload.change === "sources-added"
        ? `${event.payload.addedSourceCount} source(s) added; a new evidence assessment is available.`
        : event.payload.change === "omission-restored"
          ? `${event.payload.restoredOmissionCount} omitted block(s) restored.`
          : "The context was explicitly prepared again.";
      break;
    case "model-selection.assessed": {
      const selection = event.payload.selection;
      result.title = selection.status === "unavailable" ? "Model advice unavailable"
        : selection.action === "recommend-model" ? "Model change suggested"
          : selection.action === "gather-evidence" ? "Model advice needs evidence" : "Current model retained";
      result.tone = selection.status === "unavailable" || selection.action === "gather-evidence" ? "warning" : "neutral";
      result.preparationId = event.payload.preparationId;
      result.description = selection.reasons[0] ?? "The post-context model-selection stage completed.";
      result.details = [
        { label: "Current model", value: selection.currentModelId ?? "Unknown" },
        { label: "Recommended model", value: selection.recommendedModelId ?? "None" },
        { label: "Input estimate", value: `${count(selection.inputTokens.count)} tokens` },
      ];
      break;
    }
    case "model-selection.decided":
      result.title = event.payload.decision === "accepted" ? "Model suggestion accepted"
        : event.payload.decision === "rejected" ? "Model suggestion rejected"
          : event.payload.decision === "unconfirmed" ? "Model change unconfirmed" : "Model decision unavailable";
      result.tone = event.payload.decision === "accepted" ? "positive"
        : event.payload.decision === "rejected" ? "neutral" : "warning";
      result.preparationId = event.payload.preparationId;
      result.description = event.payload.decision === "accepted"
        ? "The host confirmed the selected model change. Prompt submission remains separate."
        : event.payload.decision === "rejected"
          ? "The suggestion was rejected and the host model was not changed."
          : "The host did not confirm a completed model change.";
      result.details = [
        { label: "Choice", value: event.payload.choice },
        { label: "Observed model", value: event.payload.observedCurrentModelId ?? "Unknown" },
      ];
      break;
    case "gate.evaluated":
      result.title = event.payload.effectivePermission === "deny" ? "Action withheld"
        : event.payload.effectivePermission === "caution" ? "Action allowed with caution" : "Action permitted";
      result.tone = event.payload.effectivePermission === "allow" ? "positive" : "warning";
      result.preparationId = event.payload.preparationId;
      result.description = event.payload.reasonCodes.length === 0
        ? "The active evidence policy permitted this action."
        : event.payload.reasonCodes.map(words).join(", ");
      result.details = [
        { label: "Policy", value: words(event.payload.policy) },
        { label: "Action", value: event.payload.requestedAction },
        { label: "Authorization", value: words(event.payload.authorizationKind) },
        {
          label: "Evidence Coverage",
          value: event.payload.evidenceCoverage === null ? "Not recorded"
            : event.payload.evidenceCoverage.coverage === null
              ? `Invalid (${words(event.payload.evidenceCoverage.workflow)})`
              : `${event.payload.evidenceCoverage.coverage}% ${event.payload.evidenceCoverage.verdict}`,
        },
      ];
      break;
    case "submission.started":
      result.title = "Submission attempted";
      result.attemptId = event.payload.attemptId;
      result.preparationId = event.payload.preparationId;
      result.suggestionId = event.payload.suggestionId;
      result.description = `The authorized payload was passed to the ${words(event.payload.destination)} send boundary.`;
      result.details = [{ label: "Full emitted payload", value: `${count(event.payload.emittedPayloadTokens.count)} estimated tokens` }];
      break;
    case "submission.finished":
      result.attemptId = event.payload.attemptId;
      result.title = event.payload.deliveryState === "submitted" ? "Context submitted"
        : event.payload.deliveryState === "unknown" ? "Delivery remains unknown" : "Context was not submitted";
      result.tone = event.payload.outcome === "completed" ? "positive" : "negative";
      result.description = event.payload.outcome === "completed"
        ? "The send interface accepted the payload. This does not establish answer quality or task success."
        : `${words(event.payload.outcome)}: ${words(event.payload.reasonCode ?? "unexpected-error")}.`;
      result.details = [
        { label: "Delivery", value: words(event.payload.deliveryState) },
        { label: "Duration", value: event.payload.duration.milliseconds === null ? "Unavailable" : `${event.payload.duration.milliseconds.toFixed(0)} ms` },
      ];
      break;
    case "audit.gap":
      result.title = "Recording gap reported";
      result.tone = "negative";
      result.description = `Recording recovered after ${words(event.payload.reason)}. Missing events are not reconstructed.`;
      result.details = [{ label: "Lost events", value: event.payload.lostEventCount === null ? "Unknown" : count(event.payload.lostEventCount) }];
      break;
  }
  return result;
}
