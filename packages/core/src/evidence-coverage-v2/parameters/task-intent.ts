import { evaluateVerifiedParameter } from "./logic.js";
import { scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";
import type { EvidenceCoverageV2PipelineParameterContext } from "./pipeline.js";

export function deriveTaskIntentFact(context: EvidenceCoverageV2PipelineParameterContext) {
  return {
    targetFailureIdentified: context.optimization.originalAnalysis.failures.length > 0,
    desiredOutcomeIdentified: context.envelope.binary.confidence >= 0.5,
    scopeIdentified: !context.envelope.binary.ambiguous,
    rootCauseRequested: /\b(?:why|cause|root cause|diagnos)/i.test(context.intake.request ?? ""),
    conflict: context.envelope.binary.ambiguous,
    provenanceIds: ["request-classification"],
  };
}

export const taskIntentParameter = Object.freeze({
  id: "task_intent",
  label: "Task intent and scope",
  definition: "The requested investigation or change, target failure, and desired outcome are clear.",
  profiles: {
    "ci-failure": { weight: 5, applicability: "required" },
    "bug-fix": { weight: 5, applicability: "required" },
  },
  evaluate: ({ assessment }) => {
    const fact = assessment.facts.taskIntent;
    const identified = [
      fact.targetFailureIdentified,
      fact.desiredOutcomeIdentified,
      fact.scopeIdentified,
    ].filter(Boolean).length;
    const status = fact.conflict ? "conflicting"
      : identified === 3 ? "satisfied" : identified > 0 ? "partial" : "absent";
    return evaluateVerifiedParameter(assessment, {
      id: "task_intent",
      status,
      provenanceIds: fact.provenanceIds,
      requiredSupport: [["request-classification"]],
      finding: status === "satisfied"
        ? "The request identifies the target failure, desired outcome, and bounded scope."
        : status === "partial"
          ? "The request identifies only part of the target failure, desired outcome, or scope."
          : status === "conflicting"
            ? "The requested outcome or scope conflicts with other verified request facts."
            : "The requested investigation or change is not identified.",
      nextAction: status === "satisfied" ? null
        : "Clarify the target failure, desired outcome, and bounded investigation or change scope.",
    });
  },
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
