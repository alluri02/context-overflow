import { addEvidenceReview, inspectReceipt, loadReview, ReviewBindingSchema } from "@context-overflow/review";
import { countTokens, hashText, utf8EstimateTokenizer } from "@context-overflow/core";
import { z } from "zod";
import { startPreview } from "@context-overflow/preview";
import { loadConfig } from "./config.js";
import { openConfiguredStore } from "./store.js";
export { resolveAutomaticPasteTelemetryConfig } from "./telemetry-config.js";
import { createCustomerModelAdapter } from "./customer-model.js";
import type { JoinedModelSession } from "./customer-model.js";
import { createModelReviewController } from "./model-review.js";
import type { AutomaticPasteWorkflow } from "./paste-workflow.js";

export function createAutomaticModelReview(session: JoinedModelSession, workflow: AutomaticPasteWorkflow) {
  return createModelReviewController({ host: createCustomerModelAdapter(session),
    context: (input) => workflow.modelSelectionRequest(input),
    observer: {
      assessed: (view) => workflow.recordModelSelectionAssessment(view),
      decided: (view, choice) => workflow.recordModelSelectionDecision(view, choice),
    },
  });
}

export { sufficiencyLabel } from "./sufficiency-label.js";
export {
  classifyDurableToolCall,
  enforceWriteGate,
  isMissingReviewGate,
  readWriteGate,
} from "./write-gate.js";
export {
  expandCopilotPastedTextPrompt,
  hasCopilotPastedTextReference,
  stripCopilotHostContext,
} from "./paste-attachment.js";
export {
  AUTOMATIC_PASTE_MIN_LINES,
  AUTOMATIC_PASTE_MIN_TOKENS,
  PipelineAutomaticPasteStateSchema,
  AutomaticPasteContinueRequestSchema,
  AutomaticPasteWorkflow,
  createAutomaticPasteWorkflow,
  isAutomaticPaste,
} from "./paste-workflow.js";
export type {
  DurableToolClassification,
  WriteGateEnforcement,
  WriteGateStatus,
} from "./write-gate.js";
export type {
  AutomaticPasteAttachment,
  AutomaticPasteCapture,
  AutomaticPasteContinueRequest,
  AutomaticPasteDispatch,
  AutomaticPastePromptResult,
  AutomaticPasteState,
  AutomaticPasteSummary,
  WorkspaceFileSelectionResult,
} from "./paste-workflow.js";
export type { WorkspaceFileEntry, WorkspaceFileListing } from "./workspace-files.js";
export type {
  CopilotPastedTextOptions,
  CopilotPastedTextSource,
  ExpandedCopilotPastedTextPrompt,
} from "./paste-attachment.js";

export async function openCanvasReview(anchor: string, session?: JoinedModelSession) {
  const config = await loadConfig(process.env.CONTEXT_OVERFLOW_CONFIG);
  const store = await openConfiguredStore(config);
  const receipt = await inspectReceipt(store, anchor);
  const modelReview = session === undefined ? undefined : createModelReviewController({
    host: createCustomerModelAdapter(session),
    context: async (input) => {
      const { binding } = z.strictObject({ binding: ReviewBindingSchema }).parse(input);
      const review = await loadReview(store, anchor, binding);
      const current = await inspectReceipt(store, anchor);
      if (current.status !== "pending" || current.binding.generation !== binding.generation
        || current.binding.revision !== binding.revision) throw new Error("Refresh the pending review before selecting a model.");
      const prompt = review.preparation.document.context.preparedText;
      return {
        schemaVersion: 1, promptOrigin: "configured-handoff", prompt,
        binding: { promptDigest: hashText(prompt), reviewGeneration: binding.generation, reviewRevision: binding.revision },
        completedSignals: current.signals,
        gate: { decision: current.gate.decision, readiness: current.readiness.status },
        inputTokens: countTokens(prompt, utf8EstimateTokenizer),
      };
    },
  });
  const preview = await startPreview({
    store,
    caseHandle: anchor,
    openReview: false,
    embedded: true,
    addEvidence: (binding, evidence) => addEvidenceReview(store, anchor, binding, evidence),
    ...(modelReview === undefined ? {} : { modelReview }),
  });
  const score = receipt.schemaVersion === 1
    ? {
        percent: receipt.gate.sufficiency.percent,
        verdict: receipt.gate.sufficiency.verdict,
      }
    : {
        percent: receipt.evidenceCoverage.coverage ?? 0,
        verdict: receipt.evidenceCoverage.verdict === "invalid"
          ? "insufficient" as const
          : receipt.evidenceCoverage.verdict,
      };
  // The canvas host renders this beside the panel title, so the score the panel explains
  // in full is legible before the panel is opened.
  return {
    ...preview,
    sufficiency: {
      percent: score.percent,
      verdict: score.verdict,
      decision: receipt.gate.decision,
      scoreKind: receipt.schemaVersion === 1
        ? "legacy-sufficiency-v1" as const
        : "evidence-coverage-v2" as const,
    },
  };
}
