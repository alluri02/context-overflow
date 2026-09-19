import { hashText } from "@context-overflow/core";
import {
  ModelAdviceProposalSchema,
  ModelSelectionRequestSchema,
  ModelSelectionResultSchema,
} from "../domain/contracts.js";
import type { ModelSelectionRequest, ModelSelectionResult } from "../domain/contracts.js";
import type { Immutable, ModelSelectorPort } from "../ports/model-selector.js";

export interface ModelSelectionStageOptions {
  readonly selector: ModelSelectorPort;
  /** Advice must never hold the evidence review indefinitely. */
  readonly deadlineMs?: number;
}

function freeze<T>(value: T): Immutable<T> {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as Immutable<T>;
}

/** Run only on the materialized prompt after the existing seven CQ results. */
export async function assessModelSelection(
  input: ModelSelectionRequest,
  options: ModelSelectionStageOptions,
): Promise<ModelSelectionResult> {
  // Invalid upstream completion/binding is a programming error, not an adapter outage.
  const request = ModelSelectionRequestSchema.parse(input);
  if (hashText(request.prompt) !== request.binding.promptDigest) {
    throw new TypeError("Model selection requires the exact prompt matching its digest.");
  }
  const deadlineMs = options.deadlineMs ?? 1_000;
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || deadlineMs > 30_000) {
    throw new RangeError("The model-selection deadline must be greater than zero and at most 30000 ms.");
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const common = {
    schemaVersion: 1 as const,
    method: "post-context-model-selection-v1" as const,
    promptOrigin: request.promptOrigin,
    binding: request.binding,
    inputTokens: request.inputTokens,
    automaticRouting: false as const,
  };
  try {
    const pending = Promise.resolve().then(() => options.selector.select(freeze(request), controller.signal));
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Model selection timed out."));
        controller.abort();
      }, deadlineMs);
    });
    const proposal = ModelAdviceProposalSchema.parse(await Promise.race([pending, timeout]));
    // Model fit depends only on the resultant/suggested prompt, never on the
    // evidence-sufficiency gate: an evidence gap is not a model-fit judgement.
    return ModelSelectionResultSchema.parse({ ...common, ...proposal, status: "ready" });
  } catch {
    // Never expose adapter exceptions: they may contain prompts, paths or account data.
    return ModelSelectionResultSchema.parse({
      ...common, status: "unavailable", action: "keep-current",
      currentModelId: null, recommendedModelId: null, eligibleModelIds: [],
      reasons: ["Model advice is unavailable. The context decision and current host model are unchanged."],
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}