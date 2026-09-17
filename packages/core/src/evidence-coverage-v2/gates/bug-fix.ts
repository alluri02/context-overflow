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
  const facts = bugFixFacts(context);
  const ids = new Set(facts.primaryFailurePoint.provenanceIds);
  return context.assessment.provenance
    .filter((item): item is Extract<EvidenceCoverageV2Provenance, {
      kind: "authorized-source-resolution";
    }> => ids.has(item.id) && item.kind === "authorized-source-resolution");
}

function dependencyResolution(context: EvidenceCoverageV2GateContext) {
  const facts = bugFixFacts(context);
  const ids = new Set(facts.dependencyContext.provenanceIds);
  return context.assessment.provenance
    .find((item): item is Extract<EvidenceCoverageV2Provenance, {
      kind: "authorized-dependency-resolution";
    }> => ids.has(item.id) && item.kind === "authorized-dependency-resolution");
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
          resolution.candidateCount === 1 && resolution.readable) ? null : failedGate(
          "primary-failure-point-resolved",
          "Primary failure-point resolution",
          "The derived failure point does not resolve uniquely to readable source within the authorized scope.",
          "Resolve ambiguity and provide authorized read access to the exact source or configuration artifact.",
        );
    },
  }),
  Object.freeze({
    id: "source-revision-compatible",
    label: "Source revision compatibility",
    evaluate: (context: EvidenceCoverageV2GateContext) => {
      const revisions = sourceResolution(context).map(({ revisionStatus }) => revisionStatus);
      return revisions.length === bugFixFacts(context).primaryFailurePoint.failures.length
        && revisions.every((revision) => revision === "compatible") ? null : failedGate(
        "source-revision-compatible",
        "Source revision compatibility",
        revisions.includes("incompatible")
          ? "The resolved source belongs to an incompatible revision."
          : "The resolved source revision is unknown or unverifiable.",
        "Checkout or supply source that can be verified against the failing run's relevant revision.",
      );
    },
  }),
  Object.freeze({
    id: "relevant-source-inspectable",
    label: "Relevant source inspection",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      sourceResolution(context).length
        === bugFixFacts(context).primaryFailurePoint.failures.length
      && sourceResolution(context).every(({ inspectable }) => inspectable) ? null : failedGate(
      "relevant-source-inspectable",
      "Relevant source inspection",
      "The relevant symbol or source section cannot be inspected.",
      "Provide authorized access to the exact relevant symbol or source section.",
    ),
  }),
  Object.freeze({
    id: "critical-dependencies-available",
    label: "Critical dependency context",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      dependencyResolution(context)?.availability !== "critical-missing"
      ? null : failedGate(
        "critical-dependencies-available",
        "Critical dependency context",
        "A critical dependency required to understand the change is unavailable.",
        "Provide authorized access to the directly relevant missing dependency.",
      ),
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
