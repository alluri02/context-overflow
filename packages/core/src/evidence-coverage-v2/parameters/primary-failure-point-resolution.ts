import { bugFixFacts, failedGate, isUsable, statusFor } from "./logic.js";
import { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const primaryFailurePointResolutionParameter = Object.freeze({
  id: "primary_failure_point_resolution",
  label: "Primary failure-point resolution",
  definition: "A primary failure point can be derived from supplied diagnostics and resolves uniquely to readable source or configuration at the relevant revision.",
  profiles: {
    "bug-fix": { weight: 18, applicability: "required" },
  },
  mandatoryGates: {
    "bug-fix": [
      {
        id: "primary-failure-point-derived",
        evaluate: (assessment) => bugFixFacts(assessment).primaryFailurePointDerived
          && isUsable(statusFor(assessment, "primary_failure_point_resolution"))
          ? null
          : failedGate(
            "primary-failure-point-derived",
            "Primary failure point",
            "A primary failure point cannot be derived from the supplied diagnostic evidence.",
            "Supply diagnostics that identify or support a file, symbol, component, or configuration change point.",
          ),
      },
      {
        id: "primary-failure-point-resolved",
        evaluate: (assessment) => bugFixFacts(assessment).primaryFailurePointResolution === "unique-readable"
          && isUsable(statusFor(assessment, "primary_failure_point_resolution"))
          ? null
          : failedGate(
            "primary-failure-point-resolved",
            "Primary failure-point resolution",
            "The derived failure point does not resolve uniquely to readable source within the authorized scope.",
            "Resolve ambiguity and provide authorized read access to the exact source or configuration artifact.",
          ),
      },
      {
        id: "source-revision-compatible",
        evaluate: (assessment) => bugFixFacts(assessment).sourceRevision !== "incompatible" ? null : failedGate(
          "source-revision-compatible",
          "Source revision compatibility",
          "The resolved source belongs to an incompatible revision.",
          "Checkout or supply source that matches the failing run's relevant revision.",
        ),
      },
      {
        id: "relevant-source-inspectable",
        evaluate: (assessment) => bugFixFacts(assessment).relevantSourceInspectable ? null : failedGate(
          "relevant-source-inspectable",
          "Relevant source inspection",
          "The relevant symbol or source section cannot be inspected.",
          "Provide authorized access to the exact relevant symbol or source section.",
        ),
      },
    ],
  },
  evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
