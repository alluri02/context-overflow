import type { EvidenceCoverageFactProvider } from "../provider-registry.js";

export const taskIntentFactProvider = Object.freeze({
  id: "task_intent",
  derive(context) {
    const binary = context.input.envelope.binary;
    return {
      targetFailureIdentified: context.failureSet.includedFailureCount > 0,
      desiredOutcomeIdentified: binary.confidence >= 0.5,
      scopeIdentified: !binary.ambiguous,
      rootCauseRequested: /\b(?:why|cause|root cause|diagnos)/i
        .test(context.input.intake.request ?? ""),
      conflict: false,
      provenanceIds: ["request-classification"],
    };
  },
} satisfies EvidenceCoverageFactProvider);
