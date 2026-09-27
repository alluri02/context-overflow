import type { EvidenceCoverageV2Provenance } from "../contracts.js";
import { failedGate, usableStatus } from "./types.js";
import type {
  EvidenceCoverageV2GateContext,
  EvidenceCoverageV2MandatoryGate,
} from "./types.js";

function bugFixFacts(context: EvidenceCoverageV2GateContext) {
  if (context.assessment.facts.workflow !== "bug-fix") {
    throw new Error("Bug-fix gate policy requires bug-fix verified facts.");
  }
  return context.assessment.facts;
}

function sourceResolution(context: EvidenceCoverageV2GateContext) {
  return context.assessment.provenance
    .filter((item): item is Extract<EvidenceCoverageV2Provenance, {
      kind: "authorized-source-resolution";
    }> => item.kind === "authorized-source-resolution");
}

export const BUG_FIX_GATES: readonly EvidenceCoverageV2MandatoryGate[] = Object.freeze([
  Object.freeze({
    id: "observed-failure-present",
    label: "Observed failure",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      usableStatus(context, "observed_failure") ? null : failedGate(
      "observed-failure-present",
      "Observed failure",
      "No observed failure is present.",
      "Supply the exact diagnostic output that records the failure.",
    ),
  }),
  Object.freeze({
    id: "failure-locus-identified",
    label: "Failure locus",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      usableStatus(context, "failure_locus") ? null : failedGate(
        "failure-locus-identified",
        "Failure locus",
        "The failed test, component, stack frame, function, or code area cannot be identified.",
        "Supply diagnostics that locate every material failure.",
      ),
  }),
  Object.freeze({
    id: "causal-connection-supported",
    label: "Causal connection",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      usableStatus(context, "causal_chain") ? null : failedGate(
      "causal-connection-supported",
      "Causal connection",
      "The causal connection to the suspected code is unsupported.",
      "Supply evidence connecting the final symptom to the behavior or condition in the suspected code.",
    ),
  }),
  Object.freeze({
    id: "critical-evidence-complete",
    label: "Critical evidence completeness",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      usableStatus(context, "evidence_completeness") ? null : failedGate(
        "critical-evidence-complete",
        "Critical evidence completeness",
        "Critical evidence is truncated or missing.",
        "Supply the untruncated failure output or specifically identified missing evidence.",
      ),
  }),
  Object.freeze({
    id: "failure-sequence-reconstructable",
    label: "Failure sequence",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      usableStatus(context, "event_sequence") ? null : failedGate(
        "failure-sequence-reconstructable",
        "Failure sequence",
        "The failure sequence cannot be reconstructed sufficiently.",
        "Supply the ordered diagnostic evidence leading to every material failure.",
      ),
  }),
  Object.freeze({
    id: "primary-failure-point-derived",
    label: "Primary failure point",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      bugFixFacts(context).primaryFailurePoint.derivedEvidenceIds.length > 0
      && usableStatus(context, "primary_failure_point_resolution") ? null : failedGate(
        "primary-failure-point-derived",
        "Primary failure point",
        "A primary failure point cannot be derived from the supplied diagnostic evidence.",
        "Supply diagnostics that identify or support a file, symbol, component, or configuration change point.",
      ),
  }),
  Object.freeze({
    id: "primary-failure-point-resolved",
    label: "Primary failure-point resolution",
    evaluate: (context: EvidenceCoverageV2GateContext) => {
      const resolutions = sourceResolution(context);
      return resolutions.length === bugFixFacts(context).primaryFailurePoint.failures.length
        && resolutions.every((resolution) =>
        resolution.candidateCount === 1 && resolution.exists) ? null : failedGate(
        "primary-failure-point-resolved",
        "Primary failure-point resolution",
        "The derived failure point does not resolve uniquely to a supplied source or an existing artifact in the authorized workspace.",
        "Resolve every primary failure point to exactly one existing source or configuration artifact.",
        );
    },
  }),
  Object.freeze({
    id: "critical-conflicts-resolved",
    label: "Critical conflicts",
    evaluate: ({ assessment }: EvidenceCoverageV2GateContext) =>
      assessment.facts.evidenceConsistency.conflicts
      .some(({ critical, state }) => critical && state === "confirmed") ? failedGate(
        "critical-conflicts-resolved",
        "Critical conflicts",
        "A critical evidence conflict remains unresolved.",
        "Resolve the conflicting run, revision, outcome, source, or failure declaration before modifying code.",
      ) : null,
  }),
]);
