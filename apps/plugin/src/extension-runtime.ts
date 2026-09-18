import {
  addEvidenceReview,
  inspectReceipt,
  intakeWithEvidence,
  loadReview,
} from "@context-overflow/review";
import { startPreview } from "@context-overflow/preview";
import { loadConfig } from "./config.js";
import { openConfiguredStore } from "./store.js";
import { createPluginEvidenceCoveragePorts } from "./pipeline-composition.js";
import { configuredRetrievalCapability } from "./evidence-coverage/retrieval-capability.js";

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
    addEvidence: async (binding, evidence) => {
      const current = await loadReview(store, anchor, binding);
      const intake = intakeWithEvidence(current.preparation, evidence);
      return addEvidenceReview(store, anchor, binding, evidence, {
        evidenceCoverage: createPluginEvidenceCoveragePorts(intake, {
          retrievalCapability: configuredRetrievalCapability(config.value.allowContentTools),
          sourceScope: config.sources,
        }),
      });
    },
  });
  // The canvas host renders this beside the panel title, so the score the panel explains
  // in full is legible before the panel is opened.
  return {
    ...preview,
    evidenceCoverage: {
      percent: receipt.schemaVersion === 2
        ? receipt.evidenceCoverage.coverage
        : receipt.gate.sufficiency.percent,
      verdict: receipt.schemaVersion === 2
        ? receipt.evidenceCoverage.verdict
        : receipt.gate.sufficiency.verdict,
      decision: receipt.gate.decision,
    },
  };
}
