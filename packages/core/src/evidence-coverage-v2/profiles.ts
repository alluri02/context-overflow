import type {
  EvidenceCoverageV2ParameterResult,
  EvidenceCoverageV2Workflow,
  NormalizedEvidenceCoverageV2Assessment,
} from "./contracts.js";
import { BUG_FIX_GATES, CI_FAILURE_GATES } from "./gates/index.js";
import {
  EVIDENCE_COVERAGE_V2_PARAMETERS,
  causalChainParameter,
  eventSequenceParameter,
  evidenceCompletenessParameter,
  evidenceConsistencyParameter,
  failureLocusParameter,
  observedFailureParameter,
  primaryFailurePointResolutionParameter,
  runRelevanceParameter,
  taskIntentParameter,
} from "./parameters/index.js";
import type { EvidenceCoverageV2ParameterStrategy } from "./parameters/types.js";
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
]);

function parameterStatus(
  parameters: ReadonlyMap<string, EvidenceCoverageV2ParameterResult>,
  id: string,
) {
  const parameter = parameters.get(id);
  if (parameter === undefined) {
    throw new Error(`Bug-fix verdict policy is missing "${id}".`);
  }
  return parameter.status;
}

export const CI_FAILURE_PROFILE = Object.freeze({
  id: "ci-failure",
  parameters: CI_PARAMETER_STRATEGIES.map((strategy) => profileParameter(strategy, "ci-failure")),
  thresholds: { sufficient: 80, partial: 60 },
  mandatoryGates: CI_FAILURE_GATES,
  capVerdict: (
    _assessment: NormalizedEvidenceCoverageV2Assessment,
    parameters: ReadonlyMap<string, EvidenceCoverageV2ParameterResult>,
    verdict: "insufficient" | "partial" | "sufficient",
  ) => verdict === "sufficient" && [
    "observed_failure",
    "failure_locus",
    "causal_chain",
    "evidence_consistency",
    "run_relevance",
    "event_sequence",
  ].some((id) => parameterStatus(parameters, id) !== "satisfied") ? "partial" : verdict,
} satisfies EvidenceCoverageV2ProfileDefinition);

export const BUG_FIX_PROFILE = Object.freeze({
  id: "bug-fix",
  parameters: BUG_FIX_PARAMETER_STRATEGIES.map((strategy) => profileParameter(strategy, "bug-fix")),
  thresholds: { sufficient: 85, partial: 65 },
  mandatoryGates: BUG_FIX_GATES,
  capVerdict: (
    _assessment: NormalizedEvidenceCoverageV2Assessment,
    parameters: ReadonlyMap<string, EvidenceCoverageV2ParameterResult>,
    verdict: "insufficient" | "partial" | "sufficient",
  ) => {
    const primary = parameterStatus(parameters, "primary_failure_point_resolution");
    if (primary === "absent" || primary === "conflicting") {
      return "insufficient";
    }
    if (verdict === "sufficient" && [
      "observed_failure",
      "failure_locus",
      "causal_chain",
      "evidence_consistency",
      "run_relevance",
      "event_sequence",
      "primary_failure_point_resolution",
    ].some((id) => parameterStatus(parameters, id) !== "satisfied")) {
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
