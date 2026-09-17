import { bugFixFacts, ciFacts, failedGate } from "./logic.js";
import { evaluateEvidenceCoverageStatus, scoreEvidenceCoverageParameter } from "./status.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./types.js";

export const evidenceConsistencyParameter = Object.freeze({
  id: "evidence_consistency",
  label: "Conflict check",
  definition: "Contradictory runs, versions, outcomes, sources, or failure declarations are resolved or explicitly reported.",
  profiles: {
    "ci-failure": { weight: 5, applicability: "required" },
    "bug-fix": { weight: 5, applicability: "required" },
  },
  mandatoryGates: {
    "ci-failure": [{
      id: "critical-conflicts-resolved",
      evaluate: (assessment) => ciFacts(assessment).criticalConflictsResolved ? null : failedGate(
        "critical-conflicts-resolved",
        "Critical conflicts",
        "A critical conflict makes the proposed diagnosis ambiguous.",
        "Identify the relevant run/revision and resolve or explicitly separate contradictory outcomes.",
      ),
    }],
    "bug-fix": [{
      id: "critical-conflicts-resolved",
      evaluate: (assessment) => bugFixFacts(assessment).criticalConflictsResolved ? null : failedGate(
        "critical-conflicts-resolved",
        "Critical conflicts",
        "A critical evidence conflict remains unresolved.",
        "Resolve the conflicting run, revision, outcome, source, or failure declaration before modifying code.",
      ),
    }],
  },
  evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
  score: scoreEvidenceCoverageParameter,
} satisfies EvidenceCoverageV2ParameterStrategy);
