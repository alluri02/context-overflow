import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import { accessibleEvidence, provenanceForRecords, record } from "./support.js";

const CAUSAL_CATEGORIES = [
  "error-message",
  "exception-type",
  "stack-frame",
  "failing-test",
] as const;

function compilerDiagnostic(messages: readonly string[]): boolean {
  return messages.some((message) =>
    /\berror\s+[A-Z]{1,8}\d+\b/.test(message)
    && /(?:[A-Za-z0-9_.-]+\.[A-Za-z0-9]+)\(\d+,\d+\)/.test(message));
}

function infrastructureCause(messages: readonly string[]): boolean {
  return messages.some((message) =>
    /\b(?:connection refused|timed out|permission denied|rate limit|disk full|out of memory)\b/i
      .test(message));
}

export const causalChainFactProvider = Object.freeze({
  id: "causal_chain",
  derive(context) {
    let supportedLinkCount = 0;
    const failures = context.failureSet.failures.map((material) => {
      const evidenceIds = accessibleEvidence(context, material.failure, CAUSAL_CATEGORIES);
      if (material.failure.nestedCauses.length > 0) {
        supportedLinkCount += material.failure.nestedCauses.length + 1;
        return record(material, "satisfied", evidenceIds, ["nested-exception-chain"]);
      }
      if (compilerDiagnostic(material.failure.messages)) {
        supportedLinkCount += 2;
        return record(material, "satisfied", evidenceIds, ["compiler-diagnostic-cause"]);
      }
      if (material.failure.assertions.length > 0) {
        supportedLinkCount += 1;
        return record(material, "partial", evidenceIds, ["assertion-symptom-without-source-cause"]);
      }
      if (infrastructureCause(material.failure.messages)) {
        supportedLinkCount += 2;
        return record(material, "satisfied", evidenceIds, ["infrastructure-cause"]);
      }
      return record(material, "absent", evidenceIds, ["causal-link-unavailable"]);
    });
    return {
      failures,
      supportedLinkCount,
      provenanceIds: provenanceForRecords(context, failures),
    };
  },
} satisfies EvidenceCoverageFactProvider);
