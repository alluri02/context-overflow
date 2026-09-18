import { TextSchema, hashText } from "@context-overflow/core";
import type { ReviewStore } from "@context-overflow/retrieval";
import { consumeApprovedReview, safeDisplay } from "@context-overflow/review";
import { HandoffResultSchema, HandoffSchema, PLUGIN_LIMITS } from "./contracts.js";
import { PluginError } from "./errors.js";

export interface FreshContextAdapter {
  readonly model: string;
  run(prompt: () => Promise<string>, signal: AbortSignal): Promise<string>;
}

export async function approvedHandoff(
  store: ReviewStore, input: unknown, adapter: FreshContextAdapter, signal: AbortSignal,
) {
  const { anchor, binding, decisionId } = HandoffSchema.parse(input);
  signal.throwIfAborted();
  // Reject before starting a provider, then check again at the actual send point.
  const approved = await consumeApprovedReview(store, anchor, binding, decisionId);
  signal.throwIfAborted();
  let sent = false;
  const response = await adapter.run(async () => {
    if (sent) {
      throw new PluginError("repeated-handoff", "Only one approved prompt may be sent per explicit handoff; automatic retries are disabled.");
    }
    signal.throwIfAborted();
    const current = await consumeApprovedReview(store, anchor, binding, decisionId);
    signal.throwIfAborted();
    sent = true;
    if (approved.deliveryDigest !== current.deliveryDigest) {
      throw new PluginError("provider-protocol", "The approved Evidence Coverage delivery changed before transmission.");
    }
    return current.preparedText;
  }, signal);
  signal.throwIfAborted();
  if (!sent) {
    throw new PluginError("provider-protocol", "The provider did not request the approved prompt; no agent response is accepted.");
  }
  if (!TextSchema.safeParse(response).success || response.length === 0) {
    throw new PluginError("provider-protocol", "The provider returned no complete, well-formed textual response.");
  }
  const utf8Bytes = Buffer.byteLength(response);
  if (utf8Bytes > PLUGIN_LIMITS.maxProviderOutputBytes) {
    throw new PluginError("provider-output-limit", "The provider response exceeded 64 KiB. It was not truncated or returned as a successful result.");
  }
  return HandoffResultSchema.parse({
    kind: "approved-copilot-response",
    caseHandle: approved.caseHandle,
    approval: approved.approval,
    ...(approved.deliveryDigest === undefined
      ? {}
      : { deliveryDigest: approved.deliveryDigest }),
    model: adapter.model,
    response: { encoding: "display-escaped", text: safeDisplay(response), hash: hashText(response), utf8Bytes },
  });
}
