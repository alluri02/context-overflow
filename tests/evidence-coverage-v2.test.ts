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
  NormalizedEvidenceCoverageV2AssessmentSchema,
  createEvidenceCoverageV2ProjectionSchema,
  decideEvidenceCoverageV2,
  evidenceCoverageV2Registry,
  evaluateEvidenceCoverageStatus,
  scoreEvidenceCoverageParameter,
  evaluateEvidenceCoverageV2,
  normalizeEvidenceCoverageV2Assessment,
  scoreEvidenceCoverageV2,
} from "@context-overflow/core/evidence-coverage-v2";
import type {
  EvidenceCoverageV2GateFacts,
  EvidenceCoverageV2Identity,
  EvidenceCoverageV2Status,
  EvidenceCoverageV2Workflow,
  NormalizedEvidenceCoverageV2Assessment,
} from "@context-overflow/core/evidence-coverage-v2";

const identity: EvidenceCoverageV2Identity = {
  caseHandle: `blob:sha256:${"0".repeat(64)}`,
  packageId: "package",
  packageDigest: `sha256:${"1".repeat(64)}`,
  payloadDigest: `sha256:${"2".repeat(64)}`,
  preparationRevision: 1,
  preparationDigest: `sha256:${"3".repeat(64)}`,
};

const ciFacts = {
  workflow: "ci-failure",
  concreteFailurePresent: true,
  targetInvestigationIdentified: true,
  failureLocusIdentified: true,
  criticalEvidenceComplete: true,
  failureSequenceReconstructable: true,
  criticalConflictsResolved: true,
  rootCauseRequested: false,
  causalEvidenceSupportsRootCause: true,
} as const;

const bugFixFacts = {
  workflow: "bug-fix",
  observedFailurePresent: true,
  causalConnectionSupported: true,
  primaryFailurePointDerived: true,
  primaryFailurePointResolution: "unique-readable",
  sourceRevision: "compatible",
  relevantSourceInspectable: true,
  dependencyAvailability: "available",
  criticalConflictsResolved: true,
} as const;

function assessment(
  workflow: EvidenceCoverageV2Workflow,
  statuses: Readonly<Record<string, EvidenceCoverageV2Status>> = {},
  gateFacts: EvidenceCoverageV2GateFacts = workflow === "ci-failure" ? ciFacts : bugFixFacts,
): NormalizedEvidenceCoverageV2Assessment {
  return NormalizedEvidenceCoverageV2AssessmentSchema.parse({
    method: "evidence-coverage-assessment-v2",
    schemaVersion: 2,
    workflow,
    identity,
    integrity: { status: "validated" },
    parameters: evidenceCoverageV2Registry.profile(workflow).parameters.map(({ id }) => ({
      id,
      status: statuses[id] ?? "satisfied",
      supportingEvidenceIds: [],
      finding: `Finding for ${id}.`,
      nextAction: null,
    })),
    gateFacts,
  });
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

test("status multipliers and optional N/A normalization are exact and deterministic", () => {
  const registry = new EvidenceCoverageV2Registry();
  for (const id of ["satisfied", "partial", "absent", "conflicting", "optional"]) {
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
      mandatoryGates: {},
      evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
      score: scoreEvidenceCoverageParameter,
    });
  }
  registry.registerProfile({
    id: "ci-failure",
    parameters: [
      { id: "satisfied", weight: 20, applicability: "required" },
      { id: "partial", weight: 20, applicability: "required" },
      { id: "absent", weight: 20, applicability: "required" },
      { id: "conflicting", weight: 20, applicability: "required" },
      { id: "optional", weight: 20, applicability: "optional" },
    ],
    thresholds: { sufficient: 80, partial: 60 },
    mandatoryGates: [],
  });
  const input = NormalizedEvidenceCoverageV2AssessmentSchema.parse({
    method: "evidence-coverage-assessment-v2",
    schemaVersion: 2,
    workflow: "ci-failure",
    identity,
    integrity: { status: "validated" },
    parameters: [
      { id: "satisfied", status: "satisfied", supportingEvidenceIds: [], finding: "Satisfied.", nextAction: null },
      { id: "partial", status: "partial", supportingEvidenceIds: [], finding: "Partial.", nextAction: null },
      { id: "absent", status: "absent", supportingEvidenceIds: [], finding: "Absent.", nextAction: "Supply it." },
      { id: "conflicting", status: "conflicting", supportingEvidenceIds: [], finding: "Conflict.", nextAction: "Resolve it." },
      { id: "optional", status: "not-applicable", supportingEvidenceIds: [], finding: "Not applicable.", nextAction: null },
    ],
    gateFacts: ciFacts,
  });
  const first = scoreEvidenceCoverageV2(input, registry);
  const second = scoreEvidenceCoverageV2(input, registry);
  assert.deepEqual(first, second);
  assert.equal(first.coverage, 37.5);
  assert.equal(first.hasConflicts, true);
  assert.deepEqual(first.parameters.map(({ normalizedWeight, earnedPoints }) => [normalizedWeight, earnedPoints]), [
    [25, 25],
    [25, 12.5],
    [25, 0],
    [25, 0],
    [0, 0],
  ]);
  const customReport = decideEvidenceCoverageV2(input, registry);
  assert.deepEqual(createEvidenceCoverageV2ProjectionSchema(registry).parse(customReport), customReport);
  assert.throws(
    () => scoreEvidenceCoverageV2(assessment("ci-failure", { task_intent: "not-applicable" })),
    /required.*cannot be not-applicable/,
  );
});

test("registry rejects duplicate, unknown, malformed, and bad-total policy", () => {
  assert.throws(
    () => evidenceCoverageV2Registry.registerParameter({
      id: "late",
      label: "Late",
      definition: "Late registration.",
      profiles: { "ci-failure": { weight: 100, applicability: "required" } },
      mandatoryGates: {},
      evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
      score: scoreEvidenceCoverageParameter,
    }),
    /sealed/,
  );
  const duplicate = new EvidenceCoverageV2Registry()
    .registerParameter({
      id: "one",
      label: "One",
      definition: "One definition.",
      profiles: { "ci-failure": { weight: 100, applicability: "required" } },
      mandatoryGates: {},
      evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
      score: scoreEvidenceCoverageParameter,
    });
  assert.throws(
    () => duplicate.registerParameter({
      id: "one",
      label: "Again",
      definition: "Again.",
      profiles: { "ci-failure": { weight: 100, applicability: "required" } },
      mandatoryGates: {},
      evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
      score: scoreEvidenceCoverageParameter,
    }),
    EvidenceCoverageV2RegistryError,
  );
  assert.throws(() => new EvidenceCoverageV2Registry().registerProfile({
    id: "ci-failure",
    parameters: [{ id: "missing", weight: 100, applicability: "required" }],
    thresholds: { sufficient: 80, partial: 60 },
    mandatoryGates: [],
  }), /unknown parameter/);
  const badTotal = new EvidenceCoverageV2Registry()
    .registerParameter({
      id: "one",
      label: "One",
      definition: "One definition.",
      profiles: { "ci-failure": { weight: 99, applicability: "required" } },
      mandatoryGates: {},
      evaluate: ({ parameter }) => evaluateEvidenceCoverageStatus(parameter),
      score: scoreEvidenceCoverageParameter,
    });
  assert.throws(() => badTotal.registerProfile({
    id: "ci-failure",
    parameters: [{ id: "one", weight: 99, applicability: "required" }],
    thresholds: { sufficient: 80, partial: 60 },
    mandatoryGates: [],
  }), /total 100/);
});

test("adapter binds the exact preparation and rejects malformed, extra, stale, and foreign evidence", () => {
  const evidenceId = "evidence:source:0:5:error-message";
  const raw = structuredClone(assessment("ci-failure"));
  raw.parameters[0]!.supportingEvidenceIds = [evidenceId];
  const context = {
    identity,
    evidenceIds: [evidenceId],
  };
  assert.deepEqual(normalizeEvidenceCoverageV2Assessment({ value: raw }, context), raw);
  for (const value of [
    null,
    { ...raw, coverage: 100 },
    { ...raw, parameters: raw.parameters.slice(1) },
  ]) {
    assert.throws(
      () => normalizeEvidenceCoverageV2Assessment({ value }, context),
      (error) => error instanceof EvidenceCoverageV2AdapterError && error.code === "invalid-assessment",
    );
  }
  assert.throws(
    () => normalizeEvidenceCoverageV2Assessment({
      value: { ...raw, identity: { ...identity, payloadDigest: `sha256:${"3".repeat(64)}` } },
    }, context),
    (error) => error instanceof EvidenceCoverageV2AdapterError && error.code === "identity-mismatch",
  );
  assert.throws(
    () => normalizeEvidenceCoverageV2Assessment({ value: raw }, { identity, evidenceIds: [] }),
    (error) => error instanceof EvidenceCoverageV2AdapterError && error.code === "unknown-citation",
  );
  const oversized = structuredClone(raw);
  oversized.parameters[0]!.finding = "x".repeat(2_049);
  assert.throws(
    () => normalizeEvidenceCoverageV2Assessment({ value: oversized }, context),
    (error) => error instanceof EvidenceCoverageV2AdapterError && error.code === "invalid-assessment",
  );
  const futureUpstreamAdapter = {
    name: "future-upstream-contract",
    requiresBoundIdentity: true,
    normalize: () => raw,
  };
  assert.throws(
    () => normalizeEvidenceCoverageV2Assessment({
      value: {},
      adapter: futureUpstreamAdapter,
    }, context),
    (error) => error instanceof EvidenceCoverageV2AdapterError && error.code === "identity-mismatch",
  );
  assert.deepEqual(normalizeEvidenceCoverageV2Assessment({
    value: {},
    adapter: futureUpstreamAdapter,
    assessedIdentity: identity,
  }, context), raw);
});

test("CI thresholds use the exact unrounded score and mandatory gates override 100 percent", () => {
  assert.equal(decideEvidenceCoverageV2(assessment("ci-failure", {
    causal_chain: "partial",
    task_intent: "partial",
    run_relevance: "partial",
  })).verdict, "sufficient");
  assert.equal(decideEvidenceCoverageV2(assessment("ci-failure", {
    causal_chain: "partial",
    observed_failure: "partial",
    failure_locus: "partial",
    evidence_completeness: "partial",
    task_intent: "partial",
  })).verdict, "partial");
  assert.equal(decideEvidenceCoverageV2(assessment("ci-failure", {
    causal_chain: "partial",
    observed_failure: "partial",
    failure_locus: "partial",
    evidence_completeness: "partial",
    task_intent: "partial",
    run_relevance: "partial",
  })).verdict, "insufficient");
  const missingFailure = decideEvidenceCoverageV2(
    assessment("ci-failure", { observed_failure: "absent" }),
  );
  assert.equal(missingFailure.coverage, 80);
  assert.equal(missingFailure.verdict, "insufficient");
  assert.deepEqual(missingFailure.failedGates.map(({ id }) => id), ["concrete-failure-present"]);

  const failures: EvidenceCoverageV2GateFacts[] = [
    { ...ciFacts, concreteFailurePresent: false },
    { ...ciFacts, targetInvestigationIdentified: false },
    { ...ciFacts, failureLocusIdentified: false },
    { ...ciFacts, criticalEvidenceComplete: false },
    { ...ciFacts, failureSequenceReconstructable: false },
    { ...ciFacts, criticalConflictsResolved: false },
    { ...ciFacts, rootCauseRequested: true, causalEvidenceSupportsRootCause: false },
  ];
  for (const facts of failures) {
    const report = decideEvidenceCoverageV2(assessment("ci-failure", {}, facts));
    assert.equal(report.coverage, 100);
    assert.equal(report.verdict, "insufficient");
    assert.equal(report.shadowAction, "block");
    assert.equal(report.proposedExitCode, 2);
    assert.equal(report.failedGates.length, 1);
  }
});

test("parameter strategies reconcile dummy statuses with mandatory workflow behavior", () => {
  const ciCases: Array<{
    statuses: Readonly<Record<string, EvidenceCoverageV2Status>>;
    facts?: EvidenceCoverageV2GateFacts;
    gate: string;
  }> = [
    { statuses: { observed_failure: "absent" }, gate: "concrete-failure-present" },
    { statuses: { task_intent: "absent" }, gate: "target-investigation-identified" },
    { statuses: { run_relevance: "absent" }, gate: "target-investigation-identified" },
    { statuses: { failure_locus: "absent" }, gate: "failure-locus-identified" },
    { statuses: { evidence_completeness: "absent" }, gate: "critical-evidence-complete" },
    { statuses: { event_sequence: "absent" }, gate: "failure-sequence-reconstructable" },
    {
      statuses: { causal_chain: "absent" },
      facts: { ...ciFacts, rootCauseRequested: true },
      gate: "requested-root-cause-supported",
    },
  ];
  for (const candidate of ciCases) {
    const report = decideEvidenceCoverageV2(assessment(
      "ci-failure",
      candidate.statuses,
      candidate.facts ?? ciFacts,
    ));
    assert.equal(report.verdict, "insufficient");
    assert.ok(report.failedGates.some(({ id }) => id === candidate.gate), candidate.gate);
  }
  const noncriticalConflict = decideEvidenceCoverageV2(assessment("ci-failure", {
    evidence_consistency: "conflicting",
  }));
  assert.equal(noncriticalConflict.hasConflicts, true);
  assert.equal(noncriticalConflict.failedGates.some(({ id }) => id === "critical-conflicts-resolved"), false);

  const bugCases: Array<{
    statuses: Readonly<Record<string, EvidenceCoverageV2Status>>;
    gate: string;
  }> = [
    { statuses: { observed_failure: "absent" }, gate: "observed-failure-present" },
    { statuses: { causal_chain: "absent" }, gate: "causal-connection-supported" },
    { statuses: { primary_failure_point_resolution: "absent" }, gate: "primary-failure-point-derived" },
  ];
  for (const candidate of bugCases) {
    const report = decideEvidenceCoverageV2(assessment("bug-fix", candidate.statuses));
    assert.equal(report.verdict, "insufficient");
    assert.ok(report.failedGates.some(({ id }) => id === candidate.gate), candidate.gate);
  }
});

test("bug-fix gates and code-context caps apply after arithmetic", () => {
  const failures: EvidenceCoverageV2GateFacts[] = [
    { ...bugFixFacts, observedFailurePresent: false },
    { ...bugFixFacts, causalConnectionSupported: false },
    { ...bugFixFacts, primaryFailurePointDerived: false },
    { ...bugFixFacts, primaryFailurePointResolution: "ambiguous" },
    { ...bugFixFacts, sourceRevision: "incompatible" },
    { ...bugFixFacts, relevantSourceInspectable: false },
    { ...bugFixFacts, dependencyAvailability: "critical-missing" },
    { ...bugFixFacts, criticalConflictsResolved: false },
  ];
  for (const facts of failures) {
    const report = decideEvidenceCoverageV2(assessment("bug-fix", {}, facts));
    assert.equal(report.coverage, 100);
    assert.equal(report.verdict, "insufficient");
    assert.equal(report.proposedExitCode, 2);
  }
  for (const facts of [
    { ...bugFixFacts, dependencyAvailability: "partial" as const },
    { ...bugFixFacts, dependencyAvailability: "noncritical-missing" as const },
    { ...bugFixFacts, sourceRevision: "unknown" as const },
  ]) {
    const report = decideEvidenceCoverageV2(assessment("bug-fix", {}, facts));
    assert.equal(report.coverage, 100);
    assert.equal(report.verdict, "partial");
    assert.equal(report.shadowAction, "caution");
    assert.equal(report.proposedExitCode, 0);
  }
  assert.equal(decideEvidenceCoverageV2(assessment("bug-fix", {
    primary_failure_point_resolution: "absent",
  })).verdict, "insufficient");
  assert.equal(decideEvidenceCoverageV2(assessment("bug-fix", {
    dependency_context_coverage: "partial",
  })).verdict, "partial");
});

test("integrity failure is invalid before gates and derived report fields cannot be forged", () => {
  const input = assessment("ci-failure");
  const invalid = decideEvidenceCoverageV2({
    ...input,
    integrity: { status: "failed", reason: "Protected evidence changed." },
  });
  assert.equal(invalid.verdict, "invalid");
  assert.equal(invalid.shadowAction, "block");
  assert.equal(invalid.proposedExitCode, 3);
  const report = evaluateEvidenceCoverageV2({ value: input }, { identity, evidenceIds: [] });
  assert.deepEqual(EvidenceCoverageV2ProjectionSchema.parse(report), report);
  for (const forged of [
    { ...report, coverage: 99 },
    { ...report, verdict: "partial" },
    {
      ...report,
      parameters: report.parameters.map((parameter, index) =>
        index === 0 ? { ...parameter, normalizedWeight: 99 } : parameter),
    },
    { ...report, failedGates: [{ id: "forged", label: "Forged", finding: "Forged.", nextAction: "Forged." }] },
  ]) {
    assert.throws(() => EvidenceCoverageV2ProjectionSchema.parse(forged));
  }
});
