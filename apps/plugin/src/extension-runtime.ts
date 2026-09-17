import { addEvidenceReview, inspectReceipt } from "@context-overflow/review";
import { startPreview } from "@context-overflow/preview";
import { loadConfig } from "./config.js";
import { openConfiguredStore } from "./store.js";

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
  AUTOMATIC_PASTE_PROMPT_PREFIX,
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
  AutomaticPasteCapture,
  AutomaticPasteContinueRequest,
  AutomaticPastePromptResult,
  AutomaticPasteState,
  AutomaticPasteSummary,
} from "./paste-workflow.js";
export type {
  CopilotPastedTextOptions,
  CopilotPastedTextSource,
  ExpandedCopilotPastedTextPrompt,
} from "./paste-attachment.js";

export async function openCanvasReview(anchor: string) {
  const config = await loadConfig(process.env.CONTEXT_OVERFLOW_CONFIG);
  const store = await openConfiguredStore(config);
  const receipt = await inspectReceipt(store, anchor);
  const preview = await startPreview({
    store,
    caseHandle: anchor,
    openReview: false,
    embedded: true,
    addEvidence: (binding, evidence) => addEvidenceReview(store, anchor, binding, evidence),
  });
  // The canvas host renders this beside the panel title, so the score the panel explains
  // in full is legible before the panel is opened.
  return {
    ...preview,
    sufficiency: {
      percent: receipt.pipeline?.evidenceCoverageV2?.status === "available"
        ? Math.round(receipt.pipeline.evidenceCoverageV2.coverage) : receipt.gate.sufficiency.percent,
      verdict: receipt.pipeline?.evidenceCoverageV2?.status === "available"
        ? receipt.pipeline.evidenceCoverageV2.verdict : receipt.gate.sufficiency.verdict,
      decision: receipt.pipeline?.evidenceCoverageV2?.status === "available"
        ? receipt.pipeline.evidenceCoverageV2.verdict === "sufficient"
          || receipt.pipeline.evidenceCoverageV2.verdict === "partial"
          ? "proceed" : "gather-more-evidence"
        : receipt.gate.decision,
    },
  };
}
