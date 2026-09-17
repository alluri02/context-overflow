import {
  evaluateEvidenceCoverageV2,
  unavailableEvidenceCoverageV2,
  type EvidenceCoverageV2Projection,
} from "@context-overflow/core";
import {
  adaptPipelineEvidenceCoverageInput,
  type PipelineEvidenceCoverageV2Input,
} from "./pipeline-adapter.js";
import {
  EvidenceCoverageFactProviderRegistry,
  type EvidenceCoverageFactProvider,
} from "./provider-registry.js";
import { causalChainFactProvider } from "./providers/causal-chain.js";
import { evidenceCompletenessFactProvider } from "./providers/completeness.js";
import { evidenceConsistencyFactProvider } from "./providers/consistency.js";
import { dependencyContextFactProvider } from "./providers/dependency-context.js";
import { eventSequenceFactProvider } from "./providers/event-sequence.js";
import { failureLocusFactProvider } from "./providers/failure-locus.js";
import { observedFailureFactProvider } from "./providers/observed-failure.js";
import { primaryFailurePointFactProvider } from "./providers/primary-failure-point.js";
import { runRelevanceFactProvider } from "./providers/run-relevance.js";
import { taskIntentFactProvider } from "./providers/task-intent.js";

const PROVIDERS: readonly EvidenceCoverageFactProvider[] = Object.freeze([
  taskIntentFactProvider,
  observedFailureFactProvider,
  failureLocusFactProvider,
  causalChainFactProvider,
  evidenceCompletenessFactProvider,
  evidenceConsistencyFactProvider,
  runRelevanceFactProvider,
  eventSequenceFactProvider,
  primaryFailurePointFactProvider,
  dependencyContextFactProvider,
]);

export function createEvidenceCoverageFactProviderRegistry():
EvidenceCoverageFactProviderRegistry {
  const registry = new EvidenceCoverageFactProviderRegistry();
  for (const provider of PROVIDERS) registry.register(provider);
  return registry.seal();
}

const providerRegistry = createEvidenceCoverageFactProviderRegistry();

export async function calculatePipelineEvidenceCoverageV2(
  input: PipelineEvidenceCoverageV2Input,
): Promise<EvidenceCoverageV2Projection> {
  if (input.identity === undefined) {
    return unavailableEvidenceCoverageV2("optimizer-assessment-missing");
  }
  const envelope = input.assessment.body.classificationEnvelope;
  if (envelope === undefined) {
    return unavailableEvidenceCoverageV2("optimizer-assessment-malformed");
  }
  if (input.assessment.body.preparation.caseHandle !== input.preparation.caseHandle
    || input.assessment.body.preparation.preparedTextHash
      !== input.identity.payloadDigest) {
    return unavailableEvidenceCoverageV2("optimizer-assessment-stale-identity");
  }
  const context = await adaptPipelineEvidenceCoverageInput({
    intake: input.preparation.root.intake,
    envelope,
    optimization: input.assessment.body.optimization,
    preparation: input.preparation,
    ...(input.ports === undefined ? {} : { ports: input.ports }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    identity: input.identity,
  });
  const shared = {
    taskIntent: providerRegistry.provider("task_intent").derive(context),
    observedFailure: providerRegistry.provider("observed_failure").derive(context),
    failureLocus: providerRegistry.provider("failure_locus").derive(context),
    causalChain: providerRegistry.provider("causal_chain").derive(context),
    evidenceCompleteness: providerRegistry.provider("evidence_completeness").derive(context),
    evidenceConsistency: providerRegistry.provider("evidence_consistency").derive(context),
    runRelevance: providerRegistry.provider("run_relevance").derive(context),
    eventSequence: providerRegistry.provider("event_sequence").derive(context),
  };
  const facts = envelope.routing.kind === "ci-failure" ? {
    workflow: "ci-failure",
    ...shared,
  } : {
    workflow: "bug-fix",
    ...shared,
    primaryFailurePoint:
      providerRegistry.provider("primary_failure_point_resolution").derive(context),
    dependencyContext:
      providerRegistry.provider("dependency_context_coverage").derive(context),
  };
  return evaluateEvidenceCoverageV2({
    value: {
      method: "evidence-coverage-facts-v2",
      schemaVersion: 2,
      workflow: facts.workflow,
      identity: input.identity,
      integrity: context.integrity,
      evidenceSet: context.evidenceAccess.binding,
      provenance: context.provenance,
      facts,
    },
    assessedIdentity: input.identity,
  }, context.bindingContext);
}
