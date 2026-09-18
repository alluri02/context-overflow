import assert from "node:assert/strict";
import test from "node:test";
import {
  BUG_FIX_PROFILE,
  CI_FAILURE_PROFILE,
  EVIDENCE_COVERAGE_V2_PARAMETERS,
  EvidenceCoverageV2AdapterError,
  EvidenceCoverageV2ProjectionSchema,
  EvidenceCoverageV2Registry,
  EvidenceCoverageV2RegistryError,
  createEvidenceCoverageV2ProjectionSchema,
  decideEvidenceCoverageV2,
  evaluateEvidenceCoverageStatus,
  normalizeEvidenceCoverageV2Assessment,
  scoreEvidenceCoverageParameter,
  scoreEvidenceCoverageV2,
} from "@context-overflow/core/evidence-coverage-v2";
import type {
  EvidenceCoverageV2BindingContext,
  EvidenceCoverageV2MandatoryGate,
  EvidenceCoverageV2ParameterAssessment,
  EvidenceCoverageV2Workflow,
  NormalizedEvidenceCoverageV2Assessment,
} from "@context-overflow/core/evidence-coverage-v2";
import { coverageAssessmentForContext } from "./evidence-coverage-v2-helpers.ts";

const identity = {
  caseHandle: `blob:sha256:${"0".repeat(64)}`,
  packageId: "package",
  packageDigest: `sha256:${"1".repeat(64)}`,
  payloadDigest: `sha256:${"2".repeat(64)}`,
  preparationRevision: 1,
  preparationDigest: `sha256:${"3".repeat(64)}`,
} as const;

function context(workflow: EvidenceCoverageV2Workflow): EvidenceCoverageV2BindingContext {
  return {
    identity,
    evidenceSet: {
      totalOccurrenceCount: 1,
      evaluatedOccurrenceCount: 1,
      digest: `sha256:${"7".repeat(64)}`,
      exemplarEvidenceIds: ["evidence:source:0:5:error-message"],
      truncated: false,
    },
    request: {
      id: "request-classification",
      kind: "request-classification",
      requestDigest: `sha256:${"4".repeat(64)}`,
      classification: {
        method: "explicit-override",
        status: "explicit",
        intent: workflow === "bug-fix" ? "implement" : "diagnose",
        candidates: [workflow === "bug-fix" ? "implement" : "diagnose"],
        reason: "Synthetic explicit classification.",
      },
      requestedOutcome: workflow === "bug-fix" ? "bug-fix" : "ci-diagnosis",
    },
    evidenceOccurrences: [{
      evidenceId: "evidence:source:0:5:error-message",
      sourceId: "source",
      range: {
        utf16: { start: 0, end: 5 },
        utf8: { start: 0, end: 5 },
      },
      category: "error-message",
      hash: `sha256:${"5".repeat(64)}`,
      visible: true,
      retrievalHandle: `blob:sha256:${"6".repeat(64)}`,
    }],
  };
}

function assessment(workflow: EvidenceCoverageV2Workflow): NormalizedEvidenceCoverageV2Assessment {
  return coverageAssessmentForContext(context(workflow), workflow);
}

function parameter(
  id: string,
  status: EvidenceCoverageV2ParameterAssessment["status"],
): EvidenceCoverageV2ParameterAssessment {
  return {
    id,
    status,
    supportingProvenanceIds: [],
    supportingEvidenceIds: [],
    finding: `${id} finding.`,
    nextAction: status === "satisfied" || status === "not-applicable" ? null : `${id} action.`,
  };
}

test("built-in profiles reproduce Aniket's exact parameter tables and thresholds", () => {
  assert.deepEqual(CI_FAILURE_PROFILE.parameters.map(({ id, weight }) => [id, weight]), [
    ["task_intent", 5],
    ["observed_failure", 20],
    ["failure_locus", 15],
    ["causal_chain", 30],
    ["evidence_completeness", 10],
    ["evidence_consistency", 5],
    ["run_relevance", 5],
    ["event_sequence", 10],
  ]);
  assert.deepEqual(CI_FAILURE_PROFILE.thresholds, { sufficient: 80, partial: 60 });
  assert.deepEqual(BUG_FIX_PROFILE.parameters.map(({ id, weight }) => [id, weight]), [
    ["task_intent", 5],
    ["observed_failure", 10],
    ["failure_locus", 10],
    ["causal_chain", 20],
    ["evidence_completeness", 8],
    ["evidence_consistency", 5],
    ["run_relevance", 5],
    ["event_sequence", 7],
    ["primary_failure_point_resolution", 18],
    ["dependency_context_coverage", 12],
  ]);
  assert.deepEqual(BUG_FIX_PROFILE.thresholds, { sufficient: 85, partial: 65 });
  assert.equal(EVIDENCE_COVERAGE_V2_PARAMETERS.length, 10);
  assert.equal(new Set(EVIDENCE_COVERAGE_V2_PARAMETERS.map(({ id }) => id)).size, 10);
});

test("status multipliers and optional N/A normalization remain exact", () => {
  const statuses = {
    satisfied: "satisfied",
    partial: "partial",
    absent: "absent",
    conflicting: "conflicting",
    optional: "not-applicable",
  } as const;
  const registry = new EvidenceCoverageV2Registry();
  for (const [id, status] of Object.entries(statuses)) {
    registry.registerParameter({
      id,
      label: id,
      definition: `${id} definition`,
      profiles: {
        "ci-failure": {
          weight: 20,
          applicability: id === "optional" ? "optional" : "required",
        },
      },
      evaluate: () => evaluateEvidenceCoverageStatus(parameter(id, status)),
      score: scoreEvidenceCoverageParameter,
    });
  }
  registry.registerProfile({
    id: "ci-failure",
    parameters: Object.keys(statuses).map((id) => ({
      id,
      weight: 20,
      applicability: id === "optional" ? "optional" : "required",
    })),
    thresholds: { sufficient: 80, partial: 60 },
    mandatoryGates: [],
  });
  const first = scoreEvidenceCoverageV2(assessment("ci-failure"), registry);
  const second = scoreEvidenceCoverageV2(assessment("ci-failure"), registry);
  assert.deepEqual(first, second);
  assert.equal(first.coverage, 37.5);
  assert.equal(first.hasConflicts, true);
  assert.deepEqual(first.parameters.map(({ normalizedWeight, earnedPoints }) => [
    normalizedWeight,
    earnedPoints,
  ]), [
    [25, 25],
    [25, 12.5],
    [25, 0],
    [25, 0],
    [0, 0],
  ]);
  const customReport = decideEvidenceCoverageV2(assessment("ci-failure"), registry);
  assert.deepEqual(createEvidenceCoverageV2ProjectionSchema(registry).parse(customReport), customReport);
});

test("positive parameter outcomes cannot score without allowed verified provenance", () => {
  const input = structuredClone(assessment("ci-failure"));
  input.facts.causalChain.provenanceIds = ["request-classification"];
  assert.throws(
    () => decideEvidenceCoverageV2(input),
    /not grounded by required verified provenance/,
  );
  assert.throws(
    () => normalizeEvidenceCoverageV2Assessment({ value: input }, context("ci-failure")),
    (error) => error instanceof EvidenceCoverageV2AdapterError
      && error.code === "invalid-assessment",
  );
});

test("gate outcomes and parameter statuses derive from the same facts", () => {
  const input = structuredClone(assessment("ci-failure"));
  input.facts.observedFailure.failures[0]!.status = "absent";
  input.facts.observedFailure.failures[0]!.evidenceIds = [];
  input.facts.observedFailure.failures[0]!.reasonCodes = ["failure-signal-unavailable"];
  input.facts.observedFailure.provenanceIds = [];
  const report = decideEvidenceCoverageV2(input);
  const observed = report.parameters.find(({ id }) => id === "observed_failure");
  assert.equal(observed?.status, "absent");
  assert.equal(observed?.earnedPoints, 0);
  assert.equal(report.coverage, 80);
  assert.equal(report.verdict, "insufficient");
  assert.deepEqual(report.failedGates.map(({ id }) => id), ["concrete-failure-present"]);
});

test("unknown or unverifiable bug-fix source revision blocks with zero primary points", () => {
  for (const revisionStatus of ["unknown", "unverifiable"] as const) {
    const input = structuredClone(assessment("bug-fix"));
    const source = input.provenance.find((item) => item.kind === "authorized-source-resolution");
    assert.ok(source && source.kind === "authorized-source-resolution");
    assert.equal(input.facts.workflow, "bug-fix");
    if (input.facts.workflow !== "bug-fix") throw new Error("Expected bug-fix facts.");
    source.revisionStatus = revisionStatus;
    input.facts.primaryFailurePoint.failures[0]!.status = "absent";
    input.facts.primaryFailurePoint.failures[0]!.reasonCodes = ["source-resolution-unverified"];
    const report = decideEvidenceCoverageV2(input);
    const primary = report.parameters.find(({ id }) => id === "primary_failure_point_resolution");
    assert.equal(primary?.status, "absent");
    assert.equal(primary?.earnedPoints, 0);
    assert.equal(report.coverage, 82);
    assert.equal(report.verdict, "insufficient");
    assert.equal(report.action, "block");
    assert.equal(report.proposedExitCode, 2);
    assert.ok(report.failedGates.some(({ id }) => id === "source-revision-compatible"));
  }
});

test("partial and noncritical dependency resolution lowers coverage and caps verdict", () => {
  for (const availability of ["partial", "noncritical-missing"] as const) {
    const input = structuredClone(assessment("bug-fix"));
    const dependency = input.provenance.find(
      (item) => item.kind === "authorized-dependency-resolution",
    );
    assert.ok(dependency && dependency.kind === "authorized-dependency-resolution");
    assert.equal(input.facts.workflow, "bug-fix");
    if (input.facts.workflow !== "bug-fix") throw new Error("Expected bug-fix facts.");
    dependency.availability = availability;
    dependency.relevantDependencies = ["one", "two"];
    dependency.resolvedDependencies = ["one"];
    dependency.missingNoncriticalDependencies =
      availability === "noncritical-missing" ? ["two"] : [];
    input.facts.dependencyContext.availability = availability;
    const report = decideEvidenceCoverageV2(input);
    const result = report.parameters.find(({ id }) => id === "dependency_context_coverage");
    assert.equal(result?.status, "partial");
    assert.equal(result?.earnedPoints, 6);
    assert.equal(report.coverage, 94);
    assert.equal(report.verdict, "partial");
    assert.equal(report.proposedExitCode, 0);
  }
  const critical = structuredClone(assessment("bug-fix"));
  const dependency = critical.provenance.find(
    (item) => item.kind === "authorized-dependency-resolution",
  );
  assert.ok(dependency && dependency.kind === "authorized-dependency-resolution");
  assert.equal(critical.facts.workflow, "bug-fix");
  if (critical.facts.workflow !== "bug-fix") throw new Error("Expected bug-fix facts.");
  dependency.availability = "critical-missing";
  dependency.relevantDependencies = ["critical dependency"];
  dependency.resolvedDependencies = [];
  dependency.missingNoncriticalDependencies = [];
  dependency.missingCriticalDependencies = ["critical dependency"];
  critical.facts.dependencyContext.availability = "critical-missing";
  const blocked = decideEvidenceCoverageV2(critical);
  assert.equal(blocked.parameters.find(({ id }) =>
    id === "dependency_context_coverage")?.status, "absent");
  assert.equal(blocked.verdict, "insufficient");
  assert.equal(blocked.proposedExitCode, 2);
  assert.ok(blocked.failedGates.some(({ id }) => id === "critical-dependencies-available"));
});

test("registry deep-copies and freezes nested parameter and gate policy objects", () => {
  const profiles = { "ci-failure": { weight: 100, applicability: "required" as const } };
  const gate: {
    id: string;
    label: string;
    evaluate: EvidenceCoverageV2MandatoryGate["evaluate"];
  } = {
    id: "stable-gate",
    label: "Stable gate",
    evaluate: () => null,
  };
  const definition = {
    id: "stable",
    label: "Stable",
    definition: "Stable definition.",
    profiles,
    evaluate: () => evaluateEvidenceCoverageStatus(parameter("stable", "satisfied")),
    score: scoreEvidenceCoverageParameter,
  };
  const registry = new EvidenceCoverageV2Registry()
    .registerParameter(definition)
    .registerProfile({
      id: "ci-failure",
      parameters: [{ id: "stable", weight: 100, applicability: "required" }],
      thresholds: { sufficient: 80, partial: 60 },
      mandatoryGates: [gate],
    })
    .seal();
  profiles["ci-failure"].weight = 1;
  gate.evaluate = () => ({
    id: "mutated",
    label: "Mutated",
    finding: "Mutated.",
    nextAction: "Mutated.",
  });
  assert.equal(Object.isFrozen(registry.parameter("stable")), true);
  assert.equal(Object.isFrozen(registry.parameter("stable").profiles), true);
  assert.equal(Object.isFrozen(registry.parameter("stable").profiles["ci-failure"]), true);
  assert.equal(Object.isFrozen(registry.profile("ci-failure")), true);
  assert.equal(Object.isFrozen(registry.profile("ci-failure").mandatoryGates), true);
  assert.equal(Object.isFrozen(registry.profile("ci-failure").mandatoryGates[0]), true);
  const report = decideEvidenceCoverageV2(assessment("ci-failure"), registry);
  assert.equal(report.coverage, 100);
  assert.equal(report.failedGates.length, 0);
  assert.throws(
    () => registry.registerParameter(definition),
    EvidenceCoverageV2RegistryError,
  );
});

test("adapter binds exact provenance and upstream mapping cannot assert final scoring fields", () => {
  const ctx = context("ci-failure");
  const raw = assessment("ci-failure");
  const normalized = normalizeEvidenceCoverageV2Assessment({ value: raw }, ctx);
  assert.deepEqual(normalized, raw);
  assert.equal(Object.isFrozen(normalized), true);
  assert.equal(Object.isFrozen(normalized.provenance), true);
  assert.equal(Object.isFrozen(normalized.facts), true);
  assert.equal(Object.isFrozen(normalized.facts.taskIntent.provenanceIds), true);
  const forged = structuredClone(raw);
  const evidence = forged.provenance.find((item) => item.kind === "visible-evidence");
  assert.ok(evidence && evidence.kind === "visible-evidence");
  evidence.occurrence.hash = `sha256:${"9".repeat(64)}`;
  assert.throws(
    () => normalizeEvidenceCoverageV2Assessment({ value: forged }, ctx),
    (error) => error instanceof EvidenceCoverageV2AdapterError
      && error.code === "unknown-citation",
  );
  const upstream = {
    normalizedFacts: raw,
    coverage: 100,
    verdict: "sufficient",
  };
  const upstreamAdapter = {
    name: "synthetic-upstream-adapter",
    requiresBoundIdentity: true,
    normalize: (value: unknown) => {
      if (typeof value !== "object" || value === null || !("normalizedFacts" in value)) {
        throw new TypeError("Missing normalized facts.");
      }
      return value.normalizedFacts;
    },
  };
  assert.deepEqual(normalizeEvidenceCoverageV2Assessment({
    value: upstream,
    adapter: upstreamAdapter,
    assessedIdentity: identity,
  }, ctx), raw);
  assert.throws(
    () => normalizeEvidenceCoverageV2Assessment({
      value: {},
      adapter: upstreamAdapter,
      assessedIdentity: identity,
    }, ctx),
    (error) => error instanceof EvidenceCoverageV2AdapterError
      && error.code === "invalid-assessment",
  );
});

test("integrity failure stays invalid and derived report fields and digests cannot be forged", () => {
  const input = structuredClone(assessment("ci-failure"));
  input.integrity = { status: "failed", reason: "Protected evidence changed." };
  const invalid = decideEvidenceCoverageV2(input);
  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.coverage, null);
  assert.equal(invalid.verdict, "invalid");
  assert.equal(invalid.action, "block");
  assert.equal(invalid.proposedExitCode, 3);
  assert.deepEqual(invalid.parameters, []);
  assert.deepEqual(EvidenceCoverageV2ProjectionSchema.parse(invalid), invalid);
  const validParameter = decideEvidenceCoverageV2(
    assessment("ci-failure"),
  ).parameters[0]!;
  for (const forged of [
    { ...invalid, coverage: 99 },
    { ...invalid, verdict: "partial" },
    { ...invalid, reportDigest: `sha256:${"9".repeat(64)}` },
    {
      ...invalid,
      parameters: [validParameter],
    },
  ]) {
    assert.throws(() => EvidenceCoverageV2ProjectionSchema.parse(forged));
  }
});
