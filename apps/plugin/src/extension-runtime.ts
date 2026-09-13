import { addEvidenceReview, inspectReceipt } from "@context-overflow/review";
import { startPreview } from "@context-overflow/preview";
import { loadConfig } from "./config.js";
import { openConfiguredStore } from "./store.js";

export {
  classifyDurableToolCall,
  enforceWriteGate,
  readWriteGate,
} from "./write-gate.js";
export {
  AUTOMATIC_PASTE_MIN_LINES,
  AUTOMATIC_PASTE_PROMPT_PREFIX,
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
  AutomaticPastePromptResult,
  AutomaticPasteState,
  AutomaticPasteSummary,
} from "./paste-workflow.js";

export async function openCanvasReview(anchor: string) {
  const config = await loadConfig(process.env.CONTEXT_OVERFLOW_CONFIG);
  const store = await openConfiguredStore(config);
  await inspectReceipt(store, anchor);
  return startPreview({
    store,
    caseHandle: anchor,
    openReview: false,
    embedded: true,
    addEvidence: (binding, evidence) => addEvidenceReview(store, anchor, binding, evidence),
  });
}
