import { ContractError } from "@context-overflow/core";
import { EvidenceLimitError } from "@context-overflow/evidence";
import { InputError, ScopeError } from "@context-overflow/intake";
import { IntegrityError, PreparationLimitError } from "@context-overflow/reducer";
import { StoreError } from "@context-overflow/retrieval";
import { ReviewError } from "@context-overflow/review";

export class PluginError extends Error {
  override readonly name = "PluginError";
  readonly code: string;
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

export function publicError(error: unknown): { code: string; message: string } {
  if (error instanceof PluginError || error instanceof ScopeError || error instanceof ReviewError || error instanceof StoreError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof ContractError) {
    return { code: "invalid-request", message: "Invalid, missing, oversized or unexpected fields. Use the advertised tool schema and current receipt binding." };
  }
  if (error instanceof InputError) {
    return { code: error.code, message: "A selected source could not be read within the UTF-8 intake limits. Check the configured files, IDs, permissions and 1 MiB/source, 4 MiB/32-source bounds." };
  }
  if (error instanceof IntegrityError || error instanceof PreparationLimitError || error instanceof EvidenceLimitError) {
    return { code: error.code, message: "The case failed integrity or preparation limits. No content is accepted. Check the trusted store or prepare a new case for fresh review." };
  }
  if (error instanceof Error && error.name === "AbortError") {
    return { code: "cancelled", message: "The operation was cancelled. Completed local mutations are not rolled back; inspect the current receipt before retrying." };
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return { code: "timeout", message: "The operation timed out. Nothing is retried automatically; an already transmitted approved prompt cannot be unsent." };
  }
  return { code: "operation-failed", message: "The local operation failed. Check the configured paths, installed host and authentication. No successful result or fallback was produced." };
}
