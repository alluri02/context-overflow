import { basename, dirname, isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { LocalFileScope, readSource } from "@context-overflow/intake";
import { DecisionSchema, ReviewBindingSchema } from "@context-overflow/review";
import { HandoffSchema, PLUGIN_LIMITS } from "./contracts.js";
import { PluginError } from "./errors.js";
import { configuredRuntime } from "./runtime.js";

const SavedReceiptSchema = z.object({ binding: ReviewBindingSchema, decision: DecisionSchema.nullable() });

export async function handoffCommand(args: string[]): Promise<void> {
  const { values, tokens } = parseArgs({
    args,
    options: { config: { type: "string" }, anchor: { type: "string" }, receipt: { type: "string" } },
    strict: true, tokens: true,
  });
  for (const name of ["config", "anchor", "receipt"]) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new PluginError("invalid-request", `Provide --${name} once.`);
    }
  }
  if (values.anchor === undefined || values.receipt === undefined || !isAbsolute(values.receipt)) {
    throw new PluginError("invalid-request", "handoff requires an independently saved --anchor and an absolute --receipt path containing the current CLI/MCP JSON receipt.");
  }
  const scope = await LocalFileScope.open(dirname(values.receipt));
  const input = await readSource({ kind: "file", id: "saved-receipt", path: basename(values.receipt) },
    PLUGIN_LIMITS.maxConfigBytes, undefined, { fileScope: scope });
  let data: unknown;
  try {
    data = JSON.parse(input.content);
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
    throw new PluginError("invalid-request", "The saved receipt must be complete UTF-8 JSON.", { cause: error });
  }
  const receipt = SavedReceiptSchema.parse(data);
  if (receipt.decision === null) {
    throw new PluginError("not-approved", "This saved receipt has no user decision. Inspect and approve in the real preview/TTY, then save its current receipt.");
  }
  const request = HandoffSchema.parse({ anchor: values.anchor, binding: receipt.binding, decisionId: receipt.decision.id });
  const runtime = await configuredRuntime(values.config ?? process.env.CONTEXT_OVERFLOW_CONFIG,
    (code) => { process.stderr.write(`Context Overflow: [${code}]\n`); });
  const controller = new AbortController();
  const cancel = () => controller.abort(new DOMException("User cancelled handoff.", "AbortError"));
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const result = await runtime.call("context_handoff", request, controller.signal);
    const encoded = JSON.stringify(result);
    if (Buffer.byteLength(encoded) > PLUGIN_LIMITS.maxResponseBytes) {
      throw new PluginError("response-limit", "The encoded handoff response exceeds 256 KiB; no partial output is emitted.");
    }
    process.stdout.write(`${encoded}\n`);
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    await runtime.close();
  }
}
