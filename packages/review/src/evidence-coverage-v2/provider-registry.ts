import type { EvidenceCoverageV2ParameterId } from "@context-overflow/core";
import type { PipelineEvidenceCoverageAdapterContext } from "./pipeline-adapter.js";

export interface EvidenceCoverageFactProvider {
  readonly id: EvidenceCoverageV2ParameterId;
  derive(context: PipelineEvidenceCoverageAdapterContext): unknown;
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

export class EvidenceCoverageFactProviderRegistry {
  readonly #providers = new Map<string, EvidenceCoverageFactProvider>();
  #sealed = false;

  register(provider: EvidenceCoverageFactProvider): this {
    if (this.#sealed) throw new TypeError("The evidence fact-provider registry is sealed.");
    if (this.#providers.has(provider.id)) {
      throw new TypeError(`Duplicate evidence fact provider "${provider.id}".`);
    }
    this.#providers.set(provider.id, deepFreeze({ ...provider }));
    return this;
  }

  provider(id: EvidenceCoverageV2ParameterId): EvidenceCoverageFactProvider {
    const provider = this.#providers.get(id);
    if (provider === undefined) {
      throw new TypeError(`Missing evidence fact provider "${id}".`);
    }
    return provider;
  }

  seal(): this {
    this.#sealed = true;
    return this;
  }
}
