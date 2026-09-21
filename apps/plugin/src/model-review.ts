import { randomUUID } from "node:crypto";
import { hashText } from "@context-overflow/core";
import {
  assessModelSelection, CapabilityPolicySchema, defaultCapabilityPolicy, HostModelSnapshotSchema,
  ModelReviewViewSchema, ModelSelectionRequestSchema, selectTaskModel,
} from "@context-overflow/model-selection";
import type {
  CapabilityPolicy, CustomerModelPort, HostModelSnapshot, ModelReviewView, ModelSelectionRequest, TaskModelSelection,
} from "@context-overflow/model-selection";
import { z } from "zod";

const DecisionSchema = z.strictObject({ adviceId: z.uuid(), choice: z.enum(["accept", "reject"]) });
export interface ModelReviewController {
  refresh(input: unknown): Promise<ModelReviewView>;
  decide(input: unknown, selection: unknown): Promise<ModelReviewView>;
  close(): void;
}

export interface ModelReviewObserver {
  assessed(view: ModelReviewView): Promise<void> | void;
  decided(view: ModelReviewView, choice: "accept" | "reject"): Promise<void> | void;
}

/** Ephemeral, canvas-owned decision state; never exposed as an agent tool. */
export function createModelReviewController(options: {
  host: CustomerModelPort;
  context(input: unknown): Promise<ModelSelectionRequest>;
  policy?: CapabilityPolicy;
  observer?: ModelReviewObserver;
}): ModelReviewController {
  const policy = CapabilityPolicySchema.parse(options.policy ?? defaultCapabilityPolicy);
  const policyDigest = hashText(JSON.stringify(policy));
  let closed = false;
  let uncertain = false;
  let current: { view: ModelReviewView; contextHash: string; host: HostModelSnapshot } | undefined;
  let tail = Promise.resolve();
  const lifetime = new AbortController();
  async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { if (closed) throw new Error("This model review is closed."); return await fn(); }
    finally { release(); }
  }
  function contextHash(request: ModelSelectionRequest): string {
    return hashText(JSON.stringify({ ...request, policyDigest }));
  }
  async function notify(operation: () => Promise<void> | void): Promise<void> {
    try {
      await operation();
    } catch {
      // Optional observability must never change model advice or host mutation.
    }
  }
  return {
    close() { closed = true; current = undefined; lifetime.abort(); },
    refresh(input) {
      return exclusive(async () => {
        current = undefined;
        const request = ModelSelectionRequestSchema.parse(await options.context(input));
        const host = HostModelSnapshotSchema.parse(await options.host.read(lifetime.signal));
        let selection: TaskModelSelection | undefined;
        const result = await assessModelSelection(request, { selector: {
          async select() {
            if (host.currentModelId === null || host.catalogStatus !== "available") throw new Error("Host metadata unavailable.");
            selection = selectTaskModel({ prompt: request.prompt, estimatedTokens: request.inputTokens.count,
              currentModelId: host.currentModelId, availableModelIds: host.models.filter(({ enabled }) => enabled).map(({ id }) => id), policy });
            return { action: selection.action, currentModelId: host.currentModelId,
              recommendedModelId: selection.recommendedModelId, eligibleModelIds: selection.eligibleModelIds,
              reasons: selection.reasons };
          },
        } });
        if (closed) throw new Error("This model review is closed.");
        // A background evidence mutation must not publish advice for the previous review.
        const verified = ModelSelectionRequestSchema.parse(await options.context(input));
        if (contextHash(verified) !== contextHash(request)) throw new Error("The review changed. Refresh model advice.");
        const view = ModelReviewViewSchema.parse({
          schemaVersion: 1, adviceId: randomUUID(), result,
          availableModels: host.models, catalogStatus: host.catalogStatus, observedCurrentModelId: host.currentModelId,
          policyVersion: policy.version, currentContextWindowTokens: selection?.currentContextWindowTokens ?? null,
          currentModelCostPerMillionTokens: selection?.currentModelCostPerMillionTokens ?? null,
          recommendedModelCostPerMillionTokens: selection?.recommendedModelCostPerMillionTokens ?? null,
          facts: selection?.facts ?? [], decision: uncertain ? "unconfirmed" : "pending",
          canAccept: !uncertain && result.action === "recommend-model" && result.status === "ready",
          message: uncertain ? "A model switch is unconfirmed. Check the host selector; this canvas will not retry it."
            : "Selecting a model is separate from approving or sending the prompt. No model has been changed by this review.",
        });
        current = { view, contextHash: contextHash(request), host };
        const output = structuredClone(view);
        if (options.observer !== undefined) await notify(() => options.observer!.assessed(output));
        return output;
      });
    },
    decide(input, selection) {
      return exclusive(async () => {
        const decision = DecisionSchema.parse(selection);
        const accepted = current;
        if (accepted === undefined || accepted.view.adviceId !== decision.adviceId || accepted.view.decision !== "pending") {
          throw new Error("This model suggestion is stale or already decided. Refresh model advice.");
        }
        const request = ModelSelectionRequestSchema.parse(await options.context(input));
        if (contextHash(request) !== accepted.contextHash) throw new Error("The prompt or review changed. Refresh model advice before deciding.");
        if (decision.choice === "reject") {
          accepted.view = ModelReviewViewSchema.parse({ ...accepted.view, decision: "rejected", canAccept: false,
            message: "Suggestion rejected. The plugin did not change your model or send the prompt." });
          const output = structuredClone(accepted.view);
          if (options.observer !== undefined) await notify(() => options.observer!.decided(output, decision.choice));
          return output;
        }
        const target = accepted.view.result.recommendedModelId;
        if (!accepted.view.canAccept || target === null || uncertain) throw new Error("There is no current eligible model suggestion to accept.");
        accepted.view = ModelReviewViewSchema.parse({ ...accepted.view, canAccept: false, decision: "unconfirmed",
          message: "Checking the host model change. Do not retry while the outcome is unknown." });
        uncertain = true;
        try {
          lifetime.signal.throwIfAborted();
          const outcome = await options.host.acceptSuggestion(target, accepted.host, lifetime.signal);
          if (closed) throw new Error("This model review is closed.");
          uncertain = !outcome.confirmed;
          accepted.view = ModelReviewViewSchema.parse({ ...accepted.view,
            observedCurrentModelId: outcome.currentModelId,
            decision: outcome.confirmed ? "accepted" : "unconfirmed",
            message: outcome.confirmed ? "Model suggestion accepted and confirmed by the host. The prompt has not been sent."
              : "The host did not confirm an immediate switch (it may be queued or require confirmation). Check the host model selector; no automatic retry will occur.",
          });
        } catch {
          accepted.view = ModelReviewViewSchema.parse({ ...accepted.view,
            message: "The model change could not be confirmed. Check the host model selector. No prompt was sent and no automatic retry will occur.",
          });
        }
        const output = structuredClone(accepted.view);
        if (options.observer !== undefined) await notify(() => options.observer!.decided(output, decision.choice));
        return output;
      });
    },
  };
}