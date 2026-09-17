import type { EvidenceCoverageFactProvider } from "../provider-registry.js";

export const dependencyContextFactProvider = Object.freeze({
  id: "dependency_context_coverage",
  derive(context) {
    return {
      availability: context.dependencyResolution?.availability ?? null,
      provenanceIds: context.dependencyResolution === null
        ? [] : ["dependency-resolution"],
    };
  },
} satisfies EvidenceCoverageFactProvider);
