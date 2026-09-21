import type { HostModelSnapshot } from "../domain/model-review.js";

export interface ModelSwitchOutcome {
  readonly confirmed: boolean;
  readonly currentModelId: string | null;
}

/** Only a joined customer-session adapter may implement this port in production. */
export interface CustomerModelPort {
  read(signal: AbortSignal): Promise<HostModelSnapshot>;
  /** Only invoked by an explicit, bound human accept decision, never by selection. */
  acceptSuggestion(modelId: string, expected: HostModelSnapshot, signal: AbortSignal): Promise<ModelSwitchOutcome>;
}