import { z } from "zod";

const TokenCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const Identity = z.string().min(1).max(512);
const UnavailableReason = z.enum([
  "assistant-usage-missing",
  "assistant-usage-incomplete",
  "assistant-usage-invalid",
  "assistant-usage-unattributed",
  "assistant-usage-ambiguous",
]);

export const CopilotUsageSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("measured"),
    inputTokens: TokenCount,
    outputTokens: TokenCount,
    cacheReadTokens: TokenCount.nullable(),
    cacheWriteTokens: TokenCount.nullable(),
    reason: z.null(),
  }),
  z.strictObject({
    status: z.literal("unavailable"),
    inputTokens: z.null(),
    outputTokens: z.null(),
    cacheReadTokens: z.null(),
    cacheWriteTokens: z.null(),
    reason: UnavailableReason,
  }),
]);

/**
 * Unmodified counts from one root assistant.usage event in SDK 1.0.13.
 * Source: dist/generated/session-events.d.ts, AssistantUsageData. Its apiCallId
 * is matched to AssistantMessageData.apiCallId, not the assistant messageId.
 * Input/output counts must be reported; omitted cache counts remain null, not zero.
 * No totals are inferred from session usage, response text or billing fields.
 */
export type CopilotUsage = z.infer<typeof CopilotUsageSchema>;
export type CopilotUsageUnavailableReason = z.infer<typeof UnavailableReason>;

export interface CopilotMeasuredResult {
  /** Exact complete assistant text, without display escaping or normalization. */
  text: string;
  /** Session modelId verified by rpc.model.getCurrent; every observed model must match. */
  effectiveModel: string;
  usage: CopilotUsage;
  /** SDK duration is API-call duration, not documented inference-only time. */
  providerInferenceMs: null;
}

export const COPILOT_MEASUREMENT_SUPPORT = Object.freeze({
  sdkVersion: "1.0.13",
  usageEvent: "assistant.usage",
  usageIdentity: "assistant.usage.data.apiCallId=assistant.message.data.apiCallId",
  providerInferenceMs: Object.freeze({ status: "unavailable", reason: "sdk-does-not-report-inference-only-time" }),
  seed: Object.freeze({ status: "provider-controlled", value: null, reason: "not-exposed-by-sdk" }),
  temperature: Object.freeze({ status: "provider-controlled", value: null, reason: "not-exposed-by-sdk" }),
} as const);

export function unavailableCopilotUsage(reason: CopilotUsageUnavailableReason = "assistant-usage-missing"): CopilotUsage {
  return { status: "unavailable", inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reason };
}

const UsageEvent = z.object({
  id: Identity,
  data: z.object({
    apiCallId: Identity.optional(),
    inputTokens: TokenCount.optional(),
    outputTokens: TokenCount.optional(),
    cacheReadTokens: TokenCount.optional(),
    cacheWriteTokens: TokenCount.optional(),
    finishReason: z.string().max(64).optional(),
  }),
});

/** Retains only bounded accounting fields, never provider diagnostics or billing data. */
export class AssistantUsageMeasurement {
  #event: z.infer<typeof UsageEvent> | undefined;
  #usage = unavailableCopilotUsage();
  #invalid = false;

  observe(event: unknown): void {
    if (this.#invalid) return;
    const parsed = UsageEvent.safeParse(event);
    if (!parsed.success) {
      this.#invalid = true;
      this.#usage = unavailableCopilotUsage("assistant-usage-invalid");
      return;
    }
    if (this.#event !== undefined) {
      // Only an identical event ID and accounting payload is an idempotent replay.
      // A second event for the same call is ambiguous, not another billable call.
      if (JSON.stringify(this.#event) !== JSON.stringify(parsed.data)) {
        this.#invalid = true;
        this.#usage = unavailableCopilotUsage("assistant-usage-ambiguous");
      }
      return;
    }
    this.#event = parsed.data;
    const data = parsed.data.data;
    if (data.apiCallId === undefined) {
      this.#usage = unavailableCopilotUsage("assistant-usage-unattributed");
    } else if (data.inputTokens === undefined || data.outputTokens === undefined) {
      this.#usage = unavailableCopilotUsage("assistant-usage-incomplete");
    } else {
      this.#usage = {
        status: "measured", inputTokens: data.inputTokens, outputTokens: data.outputTokens,
        cacheReadTokens: data.cacheReadTokens ?? null, cacheWriteTokens: data.cacheWriteTokens ?? null, reason: null,
      };
    }
  }

  result(apiCallId: string | undefined): CopilotUsage {
    if (this.#usage.status === "measured" && (apiCallId === undefined || apiCallId !== this.#event?.data.apiCallId)) {
      return unavailableCopilotUsage("assistant-usage-unattributed");
    }
    return this.#usage;
  }
}
