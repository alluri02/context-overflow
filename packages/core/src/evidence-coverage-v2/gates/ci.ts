import { failedGate, usableStatus } from "./types.js";
import type {
  EvidenceCoverageV2GateContext,
  EvidenceCoverageV2MandatoryGate,
} from "./types.js";

export const CI_FAILURE_GATES: readonly EvidenceCoverageV2MandatoryGate[] = Object.freeze([
  Object.freeze({
    id: "concrete-failure-present",
    label: "Concrete failure signal",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      usableStatus(context, "observed_failure") ? null : failedGate(
      "concrete-failure-present",
      "Concrete failure signal",
      "No concrete failure signal is present.",
      "Supply the exact failing test, exception, assertion, compiler error, timeout, exit code, crash, or incorrect result.",
    ),
  }),
  Object.freeze({
    id: "target-investigation-identified",
    label: "Target investigation",
    evaluate: (context: EvidenceCoverageV2GateContext) => usableStatus(context, "task_intent")
      && usableStatus(context, "run_relevance") ? null : failedGate(
        "target-investigation-identified",
        "Target investigation",
        "The target run or requested investigation cannot be identified.",
        "Name the failing run and the investigation or explanation requested.",
      ),
  }),
  Object.freeze({
    id: "failure-locus-identified",
    label: "Failure locus",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      usableStatus(context, "failure_locus") ? null : failedGate(
      "failure-locus-identified",
      "Failure locus",
      "The failed job, step, command, test, or component cannot be identified.",
      "Supply the workflow, job, step, command, test, or component where the failure surfaced.",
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
      "Supply the untruncated failure output or the named missing artifact.",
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
      "Supply source ordering, run/job identifiers, step boundaries, trace IDs, timestamps, or causal markers.",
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
        "A critical conflict makes the proposed diagnosis ambiguous.",
        "Identify the relevant run/revision and resolve or explicitly separate contradictory outcomes.",
      ) : null,
  }),
  Object.freeze({
    id: "requested-root-cause-supported",
    label: "Requested root cause",
    evaluate: (context: EvidenceCoverageV2GateContext) =>
      !context.assessment.facts.taskIntent.rootCauseRequested
      || usableStatus(context, "causal_chain") ? null : failedGate(
        "requested-root-cause-supported",
        "Requested root cause",
        "A root cause was requested, but no causal evidence supports one.",
        "Supply the underlying diagnostic evidence or limit the requested outcome to failure identification.",
      ),
  }),
]);
