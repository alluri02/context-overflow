import type {
  EvidenceCoverageV2Workflow,
  NormalizedEvidenceCoverageV2Assessment,
} from "./contracts.js";
import {
  EVIDENCE_COVERAGE_V2_PARAMETERS,
  causalChainParameter,
  dependencyContextCoverageParameter,
  eventSequenceParameter,
  evidenceCompletenessParameter,
  evidenceConsistencyParameter,
  failureLocusParameter,
  observedFailureParameter,
  primaryFailurePointResolutionParameter,
  runRelevanceParameter,
  taskIntentParameter,
} from "./parameters/index.js";
import type {
  EvidenceCoverageV2MandatoryGate,
  EvidenceCoverageV2ParameterStrategy,
} from "./parameters/types.js";
import { EvidenceCoverageV2Registry } from "./registry.js";
import type { EvidenceCoverageV2ProfileDefinition } from "./registry.js";

function profileParameter(
  strategy: EvidenceCoverageV2ParameterStrategy,
  workflow: EvidenceCoverageV2Workflow,
) {
  const configuration = strategy.profiles[workflow];
  if (configuration === undefined) {
    throw new Error(`Parameter "${strategy.id}" is not configured for profile "${workflow}".`);
  }
  return Object.freeze({ id: strategy.id, ...configuration });
}

function gatesForProfile(
  strategies: readonly EvidenceCoverageV2ParameterStrategy[],
  workflow: EvidenceCoverageV2Workflow,
): readonly EvidenceCoverageV2MandatoryGate[] {
  return Object.freeze(strategies.flatMap((strategy) => strategy.mandatoryGates[workflow] ?? []));
}

const CI_PARAMETER_STRATEGIES = Object.freeze([
  taskIntentParameter,
  observedFailureParameter,
  failureLocusParameter,
  causalChainParameter,
  evidenceCompletenessParameter,
  evidenceConsistencyParameter,
  runRelevanceParameter,
  eventSequenceParameter,
]);

const BUG_FIX_PARAMETER_STRATEGIES = Object.freeze([
  taskIntentParameter,
  observedFailureParameter,
  failureLocusParameter,
  causalChainParameter,
  evidenceCompletenessParameter,
  evidenceConsistencyParameter,
  runRelevanceParameter,
  eventSequenceParameter,
  primaryFailurePointResolutionParameter,
  dependencyContextCoverageParameter,
]);

function assessmentStatus(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  id: "primary_failure_point_resolution" | "dependency_context_coverage",
) {
  const parameter = assessment.parameters.find((candidate) => candidate.id === id);
  if (parameter === undefined) {
    throw new Error(`Bug-fix assessment is missing "${id}".`);
  }
  return parameter.status;
}

export const CI_FAILURE_PROFILE = Object.freeze({
  id: "ci-failure",
  parameters: CI_PARAMETER_STRATEGIES.map((strategy) => profileParameter(strategy, "ci-failure")),
  thresholds: { sufficient: 80, partial: 60 },
  mandatoryGates: gatesForProfile(CI_PARAMETER_STRATEGIES, "ci-failure"),
} satisfies EvidenceCoverageV2ProfileDefinition);

export const BUG_FIX_PROFILE = Object.freeze({
  id: "bug-fix",
  parameters: BUG_FIX_PARAMETER_STRATEGIES.map((strategy) => profileParameter(strategy, "bug-fix")),
  thresholds: { sufficient: 85, partial: 65 },
  mandatoryGates: gatesForProfile(BUG_FIX_PARAMETER_STRATEGIES, "bug-fix"),
  capVerdict: (assessment, verdict) => {
    if (assessment.workflow !== "bug-fix" || assessment.gateFacts.workflow !== "bug-fix") {
      throw new Error("Bug-fix verdict policy requires a bug-fix assessment.");
    }
    const primary = assessmentStatus(assessment, "primary_failure_point_resolution");
    if (primary === "absent" || primary === "conflicting") {
      return "insufficient";
    }
    const dependency = assessmentStatus(assessment, "dependency_context_coverage");
    if (verdict === "sufficient" && (
      primary === "partial"
      || dependency !== "satisfied"
      || assessment.gateFacts.sourceRevision === "unknown"
      || assessment.gateFacts.dependencyAvailability === "partial"
      || assessment.gateFacts.dependencyAvailability === "noncritical-missing"
    )) {
      return "partial";
    }
    return verdict;
  },
} satisfies EvidenceCoverageV2ProfileDefinition);

export function createEvidenceCoverageV2Registry(): EvidenceCoverageV2Registry {
  const registry = new EvidenceCoverageV2Registry();
  for (const parameter of EVIDENCE_COVERAGE_V2_PARAMETERS) {
    registry.registerParameter(parameter);
  }
  registry.registerProfile(CI_FAILURE_PROFILE);
  registry.registerProfile(BUG_FIX_PROFILE);
  return registry.seal();
}

export const evidenceCoverageV2Registry = createEvidenceCoverageV2Registry();
