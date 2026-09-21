import type { EvidenceRetrievalCapability } from "@context-overflow/review";

export function configuredRetrievalCapability(
  enabled: boolean,
): EvidenceRetrievalCapability {
  return {
    id: "configured-review-retrieval",
    version: "configured-review-retrieval-v1",
    async canRetrieve(_input, signal) {
      signal.throwIfAborted();
      return enabled;
    },
  };
}
