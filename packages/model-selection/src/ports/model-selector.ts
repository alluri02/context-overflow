import type { ModelSelectionRequest } from "../domain/contracts.js";

export type Immutable<T> = T extends object ? { readonly [Key in keyof T]: Immutable<T[Key]> } : T;

/**
 * Driven port for the future MF engine and joined-host composition.
 * Implementations must only recommend host-confirmed, policy-eligible models.
 * There is intentionally no send, prompt-rewrite, or model-switch operation.
 * Output is unknown because adapters are a validation boundary.
 */
export interface ModelSelectorPort {
  select(request: Immutable<ModelSelectionRequest>, signal: AbortSignal): Promise<unknown>;
}