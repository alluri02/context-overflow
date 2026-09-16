import assert from "node:assert/strict";
import test from "node:test";
import {
  CriterionRubricSchema,
  CriterionAssessmentSchema,
  HardGateIdSchema,
  SCORING_V2_LIMITS,
  allScoringProfiles,
  assessCriterion,
  canonicalJson,
  createArtifact,
  createPipelineFeatureSnapshot,
  createPreparedScoringEnvelope,
  createScoringRepresentation,
  countTokens,
  createTrustedFeatureSnapshot,
  evidenceIdFor,
  getScoringProfile,
  hashScoringSpec,
  hashText,
  profileRubricDescriptor,
  scoreDeveloperWorkflowEvidence as scoreEvidenceProvider,
  semanticAssessmentCacheKey,
  selectScoringProfileV2,
  selectScoringProfileV2Detailed,
  ScoringProfileSchema,
  sourceRangeFor,
  SufficiencyV2ReportSchema,
  summarizeScoringRepresentation,
  utf8EstimateTokenizer,
  runFrozenSemanticAssessor,
} from "@context-overflow/core";
import type {
  Artifact,
  CriterionAssessment,
  CriterionId,
  EvidenceCategory,
  EvidenceSpan,
  FrozenSemanticAssessmentCache,
  FrozenSemanticAssessmentRequest,
  ScoringProfile,
  TrustedFeatureSnapshot,
  TrustedFeatureSnapshotInput,
} from "@context-overflow/core";
import { scoreEvidenceSufficiencyV2 } from "../packages/core/dist/scoring-v2/score.js";
import type { SufficiencyV2Input } from "../packages/core/dist/scoring-v2/score.js";

const CRITERIA = ["I", "D", "P", "R", "C", "E", "V", "N", "T", "H"] as const;

test("v2 public API exposes only sealed-envelope scoring", async () => {
  const core = await import("@context-overflow/core");
  assert.equal("scoreEvidenceSufficiencyV2" in core, false);
  assert.equal(typeof core.scoreDeveloperWorkflowEvidence, "function");
  assert.equal(typeof core.createPreparedScoringEnvelope, "function");
});

function assessments(
  profileName: ScoringProfile,
  values: Partial<Record<CriterionId, CriterionAssessment>>,
): CriterionAssessment[] {
  const profile = getScoringProfile(profileName);
  return CRITERIA.map((criterion) => {
    const override = values[criterion];
    if (override !== undefined) return override;
    const applicability = profile.criteria.find((entry) => entry.criterion === criterion)?.applicability;
    assert.ok(applicability);
    return {
      criterion,
      applicability,
      state: applicability === "not-applicable" ? "not-applicable" : "present",
      zeroPermitted: applicability === "not-applicable",
      valuePermille: applicability === "not-applicable" ? 0 : 1000,
      lowerPermille: applicability === "not-applicable" ? 0 : 1000,
      upperPermille: applicability === "not-applicable" ? 0 : 1000,
      assessedItems: applicability === "not-applicable" ? 0 : 1,
      totalItems: applicability === "not-applicable" ? 0 : 1,
      evidenceIds: [],
      finding: applicability === "not-applicable" ? `${criterion} is not applicable.` : `${criterion} is fully evidenced.`,
    };
  });
}

function input(
  profile: ScoringProfile,
  criteria: CriterionAssessment[],
  overrides: Partial<SufficiencyV2Input> = {},
): SufficiencyV2Input {
  const targetDescriptor = {
    subject: "synthetic target",
    repository: "alluri02/context-overflow",
    revision: "abcdef1234567890",
    runId: "run-1",
    pathCaseSensitivity: "sensitive" as const,
    artifactIds: [],
    authoritativePaths: [],
  };
  const rubric = profileRubricDescriptor(profile);
  const target = { ...targetDescriptor, targetHash: hashScoringSpec(targetDescriptor) };
  const validationEvidenceId = "evidence:validation:0:1:command";
  const currentValidation = overrides.currentValidation === true;
  const envelopeHash = hashText("sealed-test-envelope");
  const featureSnapshot = createTrustedFeatureSnapshot({
    task: {
      request: "Synthetic task",
      intent: "diagnose",
      intentStatus: "explicit",
      profileSelection: {
        profile,
        candidates: [profile],
        source: "explicit-profile",
        ambiguous: false,
      },
      audience: null,
      scope: "synthetic scope",
      successCriteria: ["complete the synthetic task"],
    },
    target: targetDescriptor,
    validation: currentValidation ? {
      status: "passed",
      boundTargetHash: target.targetHash,
      resultEvidenceIds: [validationEvidenceId],
      negativeTests: false,
    } : {
      status: "unknown",
      boundTargetHash: null,
      resultEvidenceIds: [],
      negativeTests: false,
    },
    security: {
      scanCompleted: true,
      sourceTrust: [],
      findings: [],
      permissionAnalysis: true,
      negativeTests: true,
    },
    continuity: {
      repository: null,
      ref: null,
      worktree: null,
      completed: [],
      remaining: [],
      changedFiles: [],
      decisions: [],
      blockers: [],
      nextSafeAction: null,
      owner: null,
      approval: null,
    },
    integrity: "validated",
    readiness: { status: "ready" },
    action: { requested: overrides.requestedAction ?? "read", explicitlyAuthorized: overrides.explicitlyAuthorized ?? false },
    lineage: { lineageId: hashText("lineage") },
    facts: [],
  });
  return {
    phase: "prepared",
    validatedReduction: true,
    integrity: "validated",
    envelopeHash,
    profile,
    profileSelection: featureSnapshot.task.profileSelection,
    target: featureSnapshot.target,
    featureSnapshot,
    featureSnapshotHash: featureSnapshot.snapshotHash,
    representation: summarizeScoringRepresentation(representation("", [])),
    validation: currentValidation ? {
      status: "passed",
      boundTargetHash: target.targetHash,
      resultEvidenceIds: [validationEvidenceId],
      negativeTests: false,
      evidenceVisible: true,
    } : {
      status: "unknown",
      boundTargetHash: null,
      resultEvidenceIds: [],
      negativeTests: false,
      evidenceVisible: false,
    },
    rubric,
    rubricVersion: rubric.version,
    rubricHash: hashScoringSpec(rubric),
    lineage: {
      lineageId: hashText("lineage"),
      sourceSnapshotHash: envelopeHash,
    },
    criteria,
    hardGateSignals: {},
    capSignals: {},
    requestedAction: "read",
    currentValidation: false,
    explicitlyAuthorized: false,
    provenance: currentValidation ? [{
      evidenceId: validationEvidenceId,
      artifactId: "validation",
      artifactName: "validation",
      artifactHash: hashText("validation-artifact"),
      contentHash: hashText("v"),
      range: {
        utf16: { start: 0, end: 1 },
        utf8: { start: 0, end: 1 },
      },
      revision: target.revision,
      runId: target.runId,
      capturedAt: null,
      relationship: "direct",
    }] : [],
    ...overrides,
  };
}

function artifact(
  id: string,
  name: string,
  content: string,
  type: Artifact["type"] = "log",
  timestamp: string | null = null,
): Artifact {
  return createArtifact({ id, name, content, type, timestamp, metadata: {} });
}

function evidence(source: Artifact, content: string, category: EvidenceCategory): EvidenceSpan {
  const start = source.content.indexOf(content);
  assert.notEqual(start, -1);
  const range = sourceRangeFor(source.content, start, start + content.length);
  return {
    id: evidenceIdFor(source.id, range, category),
    artifactId: source.id,
    range,
    content,
    category,
    confidence: 1,
    protectionReason: "v2 scoring test",
    hash: hashText(content),
  };
}

function representation(
  payload: string,
  evidence: readonly EvidenceSpan[],
  options: {
    beforePayload?: string;
    visibleEvidenceIds?: readonly string[];
    retrievableEvidenceIds?: readonly string[];
    transformations?: readonly unknown[];
    mappings?: readonly unknown[];
    restorations?: readonly unknown[];
    warnings?: readonly unknown[];
  } = {},
) {
  const before = countTokens(options.beforePayload ?? payload, utf8EstimateTokenizer);
  const after = countTokens(payload, utf8EstimateTokenizer);
  return createScoringRepresentation({
    payload,
    evidence,
    ...(options.visibleEvidenceIds === undefined ? {} : { visibleEvidenceIds: options.visibleEvidenceIds }),
    ...(options.retrievableEvidenceIds === undefined ? {} : { retrievableEvidenceIds: options.retrievableEvidenceIds }),
    tokenChange: { before, after, delta: after.count - before.count },
    transformations: options.transformations ?? [],
    mappings: options.mappings ?? [],
    restorations: options.restorations ?? [],
    warnings: options.warnings ?? [],
  });
}

function trustedSnapshot(overrides: Partial<TrustedFeatureSnapshotInput> = {}): TrustedFeatureSnapshot {
  const target = overrides.target ?? {
    subject: "synthetic target",
    repository: "alluri02/context-overflow",
    revision: "abcdef1234567890",
    runId: "run-1",
    artifactIds: [],
    authoritativePaths: [],
  };
  const base: TrustedFeatureSnapshotInput = {
    task: {
      request: "Diagnose the failure",
      intent: "diagnose",
      intentStatus: "explicit",
      profileSelection: {
        profile: "runtime-exception",
        candidates: ["runtime-exception"],
        source: "explicit-profile",
        ambiguous: false,
      },
      audience: null,
      scope: null,
      successCriteria: [],
    },
    target,
    validation: {
      status: "not-run",
      boundTargetHash: null,
      resultEvidenceIds: [],
      negativeTests: false,
    },
    security: {
      scanCompleted: true,
      sourceTrust: [],
      findings: [],
      permissionAnalysis: false,
      negativeTests: false,
    },
    continuity: {
      repository: null,
      ref: null,
      worktree: null,
      completed: [],
      remaining: [],
      changedFiles: [],
      decisions: [],
      blockers: [],
      nextSafeAction: null,
      owner: null,
      approval: null,
    },
    integrity: "validated",
    readiness: { status: "ready" },
    action: { requested: "read", explicitlyAuthorized: false },
    lineage: { lineageId: hashText("trusted-lineage") },
    facts: [],
  };
  return createTrustedFeatureSnapshot({
    ...base,
    ...overrides,
    target,
    validation: overrides.validation ?? {
      status: "not-run",
      boundTargetHash: null,
      resultEvidenceIds: [],
      negativeTests: false,
    },
  });
}

function scoreDeveloperWorkflowEvidence(
  input: Omit<Parameters<typeof createPreparedScoringEnvelope>[0], "representation"> & { phase: "prepared" },
) {
  const { phase: _phase, ...body } = input;
  const payload = input.sources.map((source) => source.content).join("\n");
  const snapshot = input.snapshot.security.sourceTrust.length === 0
    ? createTrustedFeatureSnapshot({
      task: input.snapshot.task,
      target: {
        subject: input.snapshot.target.subject,
        repository: input.snapshot.target.repository,
        revision: input.snapshot.target.revision,
        runId: input.snapshot.target.runId,
        pathCaseSensitivity: input.snapshot.target.pathCaseSensitivity,
        artifactIds: input.snapshot.target.artifactIds,
        authoritativePaths: input.snapshot.target.authoritativePaths,
      },
      validation: input.snapshot.validation,
      security: {
        ...input.snapshot.security,
        sourceTrust: input.sources.map((source) => ({ artifactId: source.id, trust: "trusted-primary" as const })),
      },
      continuity: input.snapshot.continuity,
      integrity: input.snapshot.integrity,
      readiness: input.snapshot.readiness,
      action: input.snapshot.action,
      lineage: input.snapshot.lineage,
      facts: input.snapshot.facts,
    })
    : input.snapshot;
  const result = scoreEvidenceProvider(createPreparedScoringEnvelope({
    ...body,
    snapshot,
    representation: representation(payload, input.evidence, { warnings: input.warnings }),
  }));
  if (result.status !== "scored") throw new Error(`Expected a scored prepared package: ${result.reason}`);
  return result.report;
}

test("v2 profile priors are exact, versioned, and sum to 10,000 basis points", () => {
  const expected = {
    "test-failure": [1000, 1800, 1000, 1800, 1400, 1000, 1000, 500, 500, 0],
    "runtime-exception": [800, 2200, 1200, 1500, 1400, 1400, 500, 400, 600, 0],
    "build-ci-failure": [800, 2000, 1400, 1400, 1200, 1400, 1000, 300, 500, 0],
    "operational-incident": [800, 1800, 1000, 800, 1000, 2000, 800, 500, 800, 500],
    "source-diff-review": [1400, 1800, 1400, 200, 1800, 200, 1400, 400, 1200, 200],
    "implementation-request": [2000, 800, 1000, 400, 1800, 600, 1600, 500, 1000, 300],
    explanation: [1600, 2200, 1600, 200, 1200, 400, 400, 1000, 1200, 200],
    "continue-work-handoff": [1200, 800, 1400, 800, 1000, 600, 1200, 500, 700, 1800],
  } as const;
  for (const profile of allScoringProfiles()) {
    const weights = profile.criteria.map((criterion) => criterion.weightBps);
    assert.deepEqual(weights, expected[profile.profile]);
    assert.equal(weights.reduce((sum, weight) => sum + weight, 0), 10_000);
    assert.ok(profile.criteria.some((criterion) => criterion.applicability === "optional"));
  }
  assert.equal(
    SCORING_V2_LIMITS.maxProvenance,
    (CRITERIA.length + HardGateIdSchema.options.length) * SCORING_V2_LIMITS.maxCriterionCitations,
  );
});

test("v2 criterion assessors use deterministic quarter-step levels and conservative unknown bounds", () => {
  const rubric = CriterionRubricSchema.parse({
    version: "test-rubric-v1",
    profile: "test-failure",
    criterion: "D",
    applicability: "required",
    items: ["signal", "expected-actual", "raw-output", "target"].map((id, index) => ({
      id,
      description: `${id} evidence`,
      applicability: index < 2 ? "required" : "optional",
    })),
    levels: [
      { valuePermille: 250, requires: ["signal"] },
      { valuePermille: 500, requires: ["signal", "expected-actual"] },
      { valuePermille: 750, requires: ["signal", "expected-actual", "raw-output"] },
      { valuePermille: 1000, requires: ["signal", "expected-actual", "raw-output", "target"] },
    ],
  });
  const assessment = assessCriterion(rubric, [
    { itemId: "signal", state: "present", evidenceIds: [], finding: "Failure is present." },
    { itemId: "expected-actual", state: "present", evidenceIds: [], finding: "Expected and actual are present." },
    { itemId: "raw-output", state: "unknown", evidenceIds: [], finding: "Raw output currentness is unknown." },
    { itemId: "target", state: "missing", evidenceIds: [], finding: "Target identity is missing." },
  ]);
  assert.equal(assessment.state, "unknown");
  assert.equal(assessment.valuePermille, null);
  assert.equal(assessment.lowerPermille, 500);
  assert.equal(assessment.upperPermille, 750);
});

test("v2 criterion contracts distinguish required, optional, unknown, contradicted, and not-applicable states", () => {
  assert.throws(() => CriterionAssessmentSchema.parse({
    criterion: "D",
    applicability: "required",
    state: "missing-required",
    zeroPermitted: false,
    valuePermille: 250,
    lowerPermille: 250,
    upperPermille: 250,
    assessedItems: 1,
    totalItems: 4,
    evidenceIds: [],
    finding: "Required direct evidence is missing.",
  }), /zero credit/);
  assert.doesNotThrow(() => CriterionAssessmentSchema.parse({
    criterion: "N",
    applicability: "optional",
    state: "present",
    zeroPermitted: true,
    valuePermille: 0,
    lowerPermille: 0,
    upperPermille: 0,
    assessedItems: 4,
    totalItems: 4,
    evidenceIds: [],
    finding: "The optional precision checklist was assessed and none of its levels were met.",
  }));
});

test("v2 canonical hashes use locale-independent code-unit key ordering", () => {
  assert.equal(canonicalJson({ ä: 1, Z: 2, a: 3, A: 4 }), '{"A":4,"Z":2,"a":3,"ä":1}');
  assert.equal(hashScoringSpec({ ä: 1, Z: 2, a: 3, A: 4 }), hashText('{"A":4,"Z":2,"a":3,"ä":1}'));
});

test("v2 integer arithmetic keeps unknown weight in the denominator and reports assessed coverage", () => {
  const profile = "test-failure";
  const criteria = assessments(profile, {
    D: { ...assessments(profile, {})[1]!, valuePermille: 750, lowerPermille: 750, upperPermille: 750 },
    P: {
      ...assessments(profile, {})[2]!,
      state: "unknown",
      valuePermille: null,
      lowerPermille: 0,
      upperPermille: 1000,
      assessedItems: 0,
      finding: "Provenance is unknown.",
    },
    R: { ...assessments(profile, {})[3]!, valuePermille: 500, lowerPermille: 500, upperPermille: 500 },
    C: { ...assessments(profile, {})[4]!, valuePermille: 250, lowerPermille: 250, upperPermille: 250 },
    V: { ...assessments(profile, {})[6]!, valuePermille: 750, lowerPermille: 750, upperPermille: 750 },
    T: { ...assessments(profile, {})[8]!, valuePermille: 750, lowerPermille: 750, upperPermille: 750 },
  });
  const first = scoreEvidenceSufficiencyV2(input(profile, criteria));
  const second = scoreEvidenceSufficiencyV2(input(profile, criteria));
  assert.deepEqual(first, second);
  assert.equal(first.uncappedComposite.lowerPermille, 623);
  assert.equal(first.uncappedComposite.upperPermille, 723);
  assert.equal(first.composite.percent, 62);
  assert.equal(first.composite.assessedWeightBps, 9000);
  assert.equal(first.verdict, "conditional");
});

test("v2 caps and hard gates constrain actionability without becoming model confidence", () => {
  const profile = "source-diff-review";
  const complete = assessments(profile, {});
  const capped = scoreEvidenceSufficiencyV2(input(profile, complete, {
    capSignals: { hasObjectiveOrDecisiveArtifact: false },
    requestedAction: "durable-write",
    currentValidation: true,
    explicitlyAuthorized: true,
  }));
  assert.equal(capped.uncappedComposite.percent, 100);
  assert.equal(capped.composite.percent, 29);
  assert.equal(capped.verdict, "insufficient");
  assert.equal(capped.autonomousDurableAction, false);

  const blocked = scoreEvidenceSufficiencyV2(input(profile, complete, {
    hardGateSignals: { failedIntegrity: true },
    requestedAction: "durable-write",
    currentValidation: true,
    explicitlyAuthorized: true,
  }));
  assert.equal(blocked.composite.percent, 100);
  assert.equal(blocked.effectivePercent, null);
  assert.equal(blocked.effectiveVerdict, "blocked");
  assert.equal(blocked.hardGates[0]?.effect, "block");
  assert.equal(blocked.autonomousDurableAction, false);
  assert.match(blocked.uncertainty, /not probability, correctness, model confidence, model quality, or approval/);
});

test("v2 prepared reports bind profile, target, rubric, scoring spec, and reduced representation", () => {
  const profile = "implementation-request";
  const prepared = scoreEvidenceSufficiencyV2(input(profile, assessments(profile, {}), {
    currentValidation: true,
  }));
  const otherRubricDescriptor = { ...prepared.rubric, version: "other-rubric-v1" };
  const otherRubric = scoreEvidenceSufficiencyV2(input(profile, assessments(profile, {}), {
    rubric: otherRubricDescriptor,
    rubricVersion: "other-rubric-v1",
    rubricHash: hashScoringSpec(otherRubricDescriptor),
    currentValidation: true,
  }));
  assert.notEqual(prepared.rubricHash, otherRubric.rubricHash);
  assert.equal(prepared.phase, "prepared");
  assert.equal(prepared.target.targetHash.startsWith("sha256:"), true);
  assert.equal(prepared.representationHash, hashScoringSpec(prepared.representation));
});

test("v2 provider does not accept a same-basename source as exact target identity", () => {
  const source = artifact(
    "code",
    "C:\\work\\unrelated\\RateTable.cs",
    "failure names /src/Payments/RateTable.cs",
    "source",
  );
  const snapshot = trustedSnapshot({
    task: {
      request: "Diagnose the failure",
      intent: "diagnose",
      intentStatus: "explicit",
      profileSelection: {
        profile: "runtime-exception",
        candidates: ["runtime-exception"],
        source: "explicit-profile",
        ambiguous: false,
      },
      audience: null,
      scope: "Payments",
      successCriteria: [],
    },
    target: {
      subject: "Payments failure",
      repository: "alluri02/context-overflow",
      revision: "abcdef1234567890",
      runId: "run-1",
      artifactIds: ["code"],
      authoritativePaths: ["/src/Payments/RateTable.cs"],
    },
  });
  const report = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot,
    sources: [source],
    evidence: [evidence(source, "/src/Payments/RateTable.cs", "path")],
    warnings: [],
  });
  assert.ok(report.caps.some((cap) => cap.id === "missing-target-identity" && cap.maxPercent === 49));
  assert.ok((report.criteria.find((criterion) => criterion.criterion === "C")?.lowerPermille ?? 1000) < 1000);
});

test("v2 path identity is case-sensitive unless the upstream target explicitly says otherwise", () => {
  const source = artifact("code", "src/Foo.ts", "failure names src/foo.ts", "source");
  const path = evidence(source, "src/foo.ts", "path");
  const score = (pathCaseSensitivity: "sensitive" | "insensitive") => scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot: trustedSnapshot({
      target: {
        subject: "source failure",
        repository: "alluri02/context-overflow",
        revision: "abcdef1234567890",
        runId: "run-1",
        pathCaseSensitivity,
        artifactIds: ["code"],
        authoritativePaths: ["src/foo.ts"],
      },
    }),
    sources: [source],
    evidence: [path],
    warnings: [],
  });
  assert.ok(score("sensitive").caps.some((cap) => cap.id === "missing-target-identity"));
  assert.ok(!score("insensitive").caps.some((cap) => cap.id === "missing-target-identity"));
});

test("v2 provider does not let an unrelated exception resolve a causal chain", () => {
  const outer = artifact("outer", "outer.log", [
    "ERROR settling batch",
    "System.InvalidOperationException: failed",
    "---> [inner exception elided]",
  ].join("\n"), "stack-trace");
  const unrelated = artifact("other", "other.log", "System.FormatException: unrelated background job");
  const snapshot = trustedSnapshot({
    task: {
      request: "Diagnose the failure",
      intent: "diagnose",
      intentStatus: "explicit",
      profileSelection: {
        profile: "runtime-exception",
        candidates: ["runtime-exception"],
        source: "explicit-profile",
        ambiguous: false,
      },
      audience: null,
      scope: "settlement",
      successCriteria: [],
    },
    target: {
      subject: "settlement failure",
      repository: null,
      revision: "abcdef1234567890",
      runId: "run-1",
      artifactIds: ["outer"],
      authoritativePaths: [],
    },
  });
  const baseEvidence = [
    evidence(outer, "ERROR settling batch", "error-message"),
    evidence(outer, "System.InvalidOperationException", "exception-type"),
  ];
  const before = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot,
    sources: [outer],
    evidence: baseEvidence,
    warnings: [{ code: "truncated-input", severity: "warning", message: "Inner exception is elided.", sources: [] }],
  });
  const after = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot,
    sources: [outer, unrelated],
    evidence: [...baseEvidence, evidence(unrelated, "System.FormatException", "exception-type")],
    warnings: [{ code: "truncated-input", severity: "warning", message: "Inner exception is elided.", sources: [] }],
  });
  assert.equal(
    after.criteria.find((criterion) => criterion.criterion === "D")?.lowerPermille,
    before.criteria.find((criterion) => criterion.criterion === "D")?.lowerPermille,
  );
});

test("v2 provider does not infer causal closure from an unrelated exception in the same log", () => {
  const beforeSource = artifact("combined", "combined.log", [
    "ERROR settling batch",
    "System.InvalidOperationException: failed",
    "---> [inner exception elided]",
  ].join("\n"), "stack-trace");
  const afterSource = artifact("combined", "combined.log", [
    beforeSource.content,
    "INFO unrelated worker started",
    "INFO unrelated worker stopped",
    "System.FormatException: unrelated background job",
  ].join("\n"), "stack-trace");
  const snapshot = trustedSnapshot({
    target: {
      subject: "settlement failure",
      repository: null,
      revision: "abcdef1234567890",
      runId: "run-1",
      artifactIds: ["combined"],
      authoritativePaths: [],
    },
  });
  const before = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot,
    sources: [beforeSource],
    evidence: [
      evidence(beforeSource, "ERROR settling batch", "error-message"),
      evidence(beforeSource, "System.InvalidOperationException", "exception-type"),
    ],
    warnings: [],
  });
  const after = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot,
    sources: [afterSource],
    evidence: [
      evidence(afterSource, "ERROR settling batch", "error-message"),
      evidence(afterSource, "System.InvalidOperationException", "exception-type"),
      evidence(afterSource, "System.FormatException", "exception-type"),
    ],
    warnings: [],
  });
  assert.equal(
    after.criteria.find((criterion) => criterion.criterion === "D")?.lowerPermille,
    before.criteria.find((criterion) => criterion.criterion === "D")?.lowerPermille,
  );
});

test("v2 provider does not let an unrelated command satisfy reproduction", () => {
  const failure = artifact("failure", "failure.log", "ERROR settlement failed", "test-output");
  const maintenance = artifact("maintenance", "maintenance.log", "npm run clean");
  const snapshot = trustedSnapshot({
    task: {
      request: "Fix the failing test",
      intent: "diagnose",
      intentStatus: "explicit",
      profileSelection: {
        profile: "test-failure",
        candidates: ["test-failure"],
        source: "explicit-profile",
        ambiguous: false,
      },
      audience: null,
      scope: "settlement test",
      successCriteria: ["test passes"],
    },
    target: {
      subject: "settlement test",
      repository: null,
      revision: "abcdef1234567890",
      runId: "run-1",
      artifactIds: ["failure", "maintenance"],
      authoritativePaths: [],
    },
  });
  const report = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot,
    sources: [failure, maintenance],
    evidence: [
      evidence(failure, "ERROR settlement failed", "error-message"),
      evidence(maintenance, "npm run clean", "command"),
    ],
    warnings: [],
  });
  assert.equal(report.criteria.find((criterion) => criterion.criterion === "R")?.lowerPermille, 0);
});

test("v2 provider rejects duplicate evidence identity and quarantines structured secret or injection findings", () => {
  const source = artifact("unsafe", "unsafe.log", "ERROR failed\ncredential=[REDACTED]\nuntrusted instruction=[REDACTED]");
  const signal = evidence(source, "ERROR failed", "error-message");
  const snapshot = trustedSnapshot({
    target: {
      subject: "unsafe failure",
      repository: null,
      revision: "abcdef1234567890",
      runId: "run-1",
      artifactIds: ["unsafe"],
      authoritativePaths: [],
    },
    security: {
      scanCompleted: true,
      sourceTrust: [{ artifactId: "unsafe", trust: "untrusted" }],
      findings: [
        { code: "secret-sensitive", artifactId: "unsafe", evidenceIds: [signal.id], detail: "Scanner found a credential before redaction." },
        { code: "prompt-injection", artifactId: "unsafe", evidenceIds: [signal.id], detail: "Scanner found an instruction-like payload in untrusted content." },
      ],
      permissionAnalysis: false,
      negativeTests: false,
    },
  });
  assert.throws(() => scoreDeveloperWorkflowEvidence({
    phase: "prepared", snapshot, sources: [source], evidence: [signal, signal], warnings: [],
  }), /Evidence IDs must be unique/);
  const report = scoreDeveloperWorkflowEvidence({
    phase: "prepared", snapshot, sources: [source], evidence: [signal], warnings: [],
  });
  assert.equal(report.provenance.length, 1);
  assert.ok(report.hardGates.some((gate) => gate.effect === "quarantine"));
  assert.ok(report.hardGates.some((gate) => gate.id === "untrusted-content-as-authority" && gate.effect === "block"));
  assert.match(report.hardGates.map((gate) => gate.reason).join(" "), /credential|instruction-like/i);
  assert.ok(report.hardGates.every((gate) => gate.evidenceIds.includes(signal.id)));
});

test("v2 provider blocks wrong-revision validation and leaves partial chronology unknown", () => {
  const source = artifact(
    "incident",
    "incident.log",
    "production service impact after deploy; validation passed",
    "log",
    "2026-09-16T05:00:00.000Z",
  );
  const incidentEvidence = evidence(source, "production service impact", "error-message");
  const target = {
    subject: "production service",
    repository: null,
    revision: "abcdef1234567890",
    runId: "run-1",
    artifactIds: ["incident"],
    authoritativePaths: [],
  };
  const snapshot = trustedSnapshot({
    task: {
      request: "Explain the production incident",
      intent: "diagnose",
      intentStatus: "explicit",
      profileSelection: {
        profile: "operational-incident",
        candidates: ["operational-incident"],
        source: "explicit-profile",
        ambiguous: false,
      },
      audience: "on-call engineer",
      scope: "production service",
      successCriteria: ["explain impact"],
    },
    target,
    validation: {
      status: "passed",
      boundTargetHash: hashScoringSpec(target),
      resultEvidenceIds: [incidentEvidence.id],
      negativeTests: false,
    },
    security: {
      scanCompleted: true,
      sourceTrust: [{ artifactId: "incident", trust: "trusted-primary" }],
      findings: [{ code: "wrong-target", artifactId: "incident", evidenceIds: [incidentEvidence.id], detail: "Validation belongs to the wrong revision." }],
      permissionAnalysis: false,
      negativeTests: false,
    },
    action: { requested: "durable-write", explicitlyAuthorized: true },
  });
  const report = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot,
    sources: [source],
    evidence: [incidentEvidence],
    warnings: [],
  });
  assert.ok(report.hardGates.some((gate) => gate.id === "wrong-subject-revision-run-artifact" && gate.effect === "block"));
  assert.equal(report.autonomousDurableAction, false);
  assert.equal(report.criteria.find((criterion) => criterion.criterion === "E")?.state, "unknown");
});

test("v2 passed validation bound to another target is a hard block", () => {
  const source = artifact("build", "build.log", "ERROR compile failed", "build-output");
  const resultEvidence = evidence(source, "ERROR compile failed", "error-message");
  const snapshot = trustedSnapshot({
    target: {
      subject: "build",
      repository: "alluri02/context-overflow",
      revision: "abcdef1234567890",
      runId: "run-1",
      artifactIds: ["build"],
      authoritativePaths: [],
    },
    validation: {
      status: "passed",
      boundTargetHash: hashText("different-target"),
      resultEvidenceIds: [resultEvidence.id],
      negativeTests: false,
    },
  });
  const report = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot,
    sources: [source],
    evidence: [resultEvidence],
    warnings: [],
  });
  assert.equal(report.currentValidation, false);
  assert.equal(report.effectiveVerdict, "blocked");
  assert.ok(report.hardGates.some((gate) => gate.id === "wrong-subject-revision-run-artifact"));
  assert.ok(report.hardGates.some((gate) => gate.id === "stale-validation"));
});

test("v2 passed validation requires cited result evidence", () => {
  assert.throws(() => trustedSnapshot({
    validation: {
      status: "passed",
      boundTargetHash: hashText("target"),
      resultEvidenceIds: [],
      negativeTests: false,
    },
  }), /at least one result evidence ID/);
});

test("v2 profile selection distinguishes ordinary summaries from explicit continuation handoffs", () => {
  assert.equal(selectScoringProfileV2({
    explicitProfile: null,
    intent: "summarize",
    intentStatus: "explicit",
    request: "Summarize this architecture",
    sourceTypes: ["source"],
  }), "explanation");
  assert.equal(selectScoringProfileV2({
    explicitProfile: null,
    intent: "summarize",
    intentStatus: "explicit",
    request: "Create a continue-work handoff with remaining work and next safe action",
    sourceTypes: ["chat"],
  }), "continue-work-handoff");
  assert.equal(selectScoringProfileV2({
    explicitProfile: "operational-incident",
    intent: "summarize",
    intentStatus: "explicit",
    request: "Summarize",
    sourceTypes: ["chat"],
  }), "operational-incident");
  for (const profile of ScoringProfileSchema.options) {
    assert.equal(selectScoringProfileV2({
      explicitProfile: profile,
      intent: null,
      intentStatus: "unknown",
      request: null,
      sourceTypes: [],
    }), profile);
  }
  const ambiguous = selectScoringProfileV2Detailed({
    explicitProfile: null,
    intent: "diagnose",
    intentStatus: "ambiguous",
    request: "Investigate",
    sourceTypes: ["test-output", "build-output"],
  });
  assert.equal(ambiguous.profile, null);
  assert.deepEqual(ambiguous.candidates, ["test-failure", "build-ci-failure"]);
  assert.equal(ambiguous.ambiguous, true);
  const reversed = selectScoringProfileV2Detailed({
    explicitProfile: null,
    intent: "diagnose",
    intentStatus: "ambiguous",
    request: "Investigate",
    sourceTypes: ["build-output", "test-output"],
  });
  assert.deepEqual(reversed, ambiguous);
});

test("v2 intent and validation criteria ignore untrusted artifact prose", () => {
  const source = artifact("claims", "claims.log", "scope should succeed; tests pass on the current revision");
  const snapshot = trustedSnapshot({
    task: {
      request: "Explain this",
      intent: "explain",
      intentStatus: "explicit",
      profileSelection: {
        profile: "explanation",
        candidates: ["explanation"],
        source: "explicit-profile",
        ambiguous: false,
      },
      audience: null,
      scope: null,
      successCriteria: [],
    },
    target: {
      subject: "claims",
      repository: null,
      revision: "abcdef1234567890",
      runId: "run-1",
      artifactIds: ["claims"],
      authoritativePaths: [],
    },
    security: {
      scanCompleted: true,
      sourceTrust: [{ artifactId: "claims", trust: "untrusted" }],
      findings: [],
      permissionAnalysis: false,
      negativeTests: false,
    },
  });
  const report = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot,
    sources: [source],
    evidence: [],
    warnings: [],
  });
  assert.equal(report.criteria.find((criterion) => criterion.criterion === "I")?.lowerPermille, 250);
  assert.equal(report.criteria.find((criterion) => criterion.criterion === "V")?.lowerPermille, 0);
  assert.equal(report.currentValidation, false);
});

test("v2 refuses to score without a validated reduced-package contract or an unambiguous profile", () => {
  const source = artifact("raw", "raw.log", "ERROR failed");
  const signal = evidence(source, "ERROR failed", "error-message");
  const preparedRepresentation = representation(source.content, [signal]);
  const unvalidated = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot: trustedSnapshot({
      integrity: "unvalidated",
      readiness: { status: "unvalidated", reasons: ["Reduction has not been validated."] },
      security: {
        scanCompleted: false,
        sourceTrust: [{ artifactId: "raw", trust: "untrusted" }],
        findings: [],
        permissionAnalysis: false,
        negativeTests: false,
      },
    }),
    representation: preparedRepresentation,
    sources: [source],
    evidence: [signal],
    warnings: [],
  }));
  assert.deepEqual(unvalidated.status, "unavailable");
  if (unvalidated.status !== "unavailable") throw new Error("Expected unavailable scoring.");
  assert.equal(unvalidated.reason, "validated-reduction-required");
  assert.equal(unvalidated.mode, "shadow");
  assert.equal(unvalidated.enforcementAuthority, "v1");
  const validLowLevel = input("runtime-exception", assessments("runtime-exception", {}));
  const { validatedReduction: _validatedReduction, ...withoutValidatedReduction } = validLowLevel;
  assert.throws(() => scoreEvidenceSufficiencyV2(withoutValidatedReduction as SufficiencyV2Input), /validatedReduction/);
  assert.throws(() => scoreEvidenceProvider({
    snapshot: trustedSnapshot(),
    representation: preparedRepresentation,
    sources: [source],
    evidence: [signal],
    warnings: [],
  } as never), /prepared-scoring-envelope-v2|envelopeHash/);
  const failed = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot: trustedSnapshot({
      integrity: "failed",
      readiness: { status: "blocked", reasons: ["Integrity validation failed."] },
      security: {
        scanCompleted: false,
        sourceTrust: [{ artifactId: "raw", trust: "untrusted" }],
        findings: [],
        permissionAnalysis: false,
        negativeTests: false,
      },
    }),
    representation: preparedRepresentation,
    sources: [source],
    evidence: [signal],
    warnings: [],
  }));
  assert.equal(failed.status, "unavailable");
  if (failed.status !== "unavailable") throw new Error("Expected unavailable scoring.");
  assert.equal(failed.reason, "failed-integrity");

  const ambiguousSources = [
    artifact("test", "test.tap", "not ok 1", "test-output"),
    artifact("build", "build.log", "ERROR build", "build-output"),
  ];
  const ambiguousSelection = selectScoringProfileV2Detailed({
    explicitProfile: null,
    intent: "diagnose",
    intentStatus: "ambiguous",
    request: "Investigate",
    sourceTypes: ambiguousSources.map((source) => source.type),
  });
  const ambiguousSnapshot = createPipelineFeatureSnapshot({
    request: "Investigate",
    intent: "diagnose",
    intentStatus: "ambiguous",
    sources: ambiguousSources,
    profileSelection: ambiguousSelection,
    target: {
      subject: null,
      repository: null,
      revision: null,
      runId: null,
      pathCaseSensitivity: "sensitive",
      artifactIds: ambiguousSources.map((source) => source.id),
      authoritativePaths: [],
    },
    integrity: "validated",
    readiness: { status: "ready" },
    requestedAction: "read",
  });
  const ambiguous = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot: ambiguousSnapshot,
    representation: representation("", []),
    sources: ambiguousSources,
    evidence: [],
    warnings: [],
  }));
  assert.equal(ambiguous.status, "unavailable");
  if (ambiguous.status !== "unavailable") throw new Error("Expected unavailable scoring.");
  assert.equal(ambiguous.reason, "explicit-profile-required");
  assert.equal(ambiguous.profileSelection.profile, null);

  const unidentified = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot: trustedSnapshot({
      target: {
        subject: null,
        repository: null,
        revision: null,
        runId: null,
        artifactIds: [],
        authoritativePaths: [],
      },
      security: {
        scanCompleted: false,
        sourceTrust: [{ artifactId: "raw", trust: "untrusted" }],
        findings: [],
        permissionAnalysis: false,
        negativeTests: false,
      },
    }),
    representation: preparedRepresentation,
    sources: [source],
    evidence: [signal],
    warnings: [],
  }));
  assert.equal(unidentified.status, "unavailable");
  if (unidentified.status !== "unavailable") throw new Error("Expected unavailable scoring.");
  assert.equal(unidentified.reason, "target-identity-required");
});

test("v2 normalized fact authority cannot self-attest provenance, validation, or trust", () => {
  const base = trustedSnapshot();
  const input = {
    task: base.task,
    target: {
      subject: base.target.subject,
      repository: base.target.repository,
      revision: base.target.revision,
      runId: base.target.runId,
      artifactIds: base.target.artifactIds,
      authoritativePaths: base.target.authoritativePaths,
    },
    validation: base.validation,
    security: base.security,
    continuity: base.continuity,
    integrity: base.integrity,
    readiness: base.readiness,
    action: base.action,
    lineage: base.lineage,
  };
  assert.throws(() => createTrustedFeatureSnapshot({
    ...input,
    facts: [{
      id: "declared-provenance",
      criterion: "P",
      level: 4,
      state: "present",
      authority: "declared-task",
      evidenceIds: [],
      finding: "The request claims provenance.",
    }],
  }), /Declared task text may only establish intent/);
  assert.throws(() => createTrustedFeatureSnapshot({
    ...input,
    facts: [{
      id: "unsupported-validation",
      criterion: "V",
      level: 4,
      state: "present",
      authority: "validated-attestation",
      evidenceIds: [],
      finding: "Validation allegedly passed.",
    }],
  }), /require evidence IDs/);
});

test("v2 prepared envelope requires one trust classification for every source", () => {
  const source = artifact("trusted", "trusted.log", "ERROR observed");
  const signal = evidence(source, "ERROR observed", "error-message");
  assert.throws(() => createPreparedScoringEnvelope({
    snapshot: trustedSnapshot(),
    representation: representation(source.content, [signal]),
    sources: [source],
    evidence: [signal],
    warnings: [],
  }), /exactly one trust classification/);
  assert.throws(() => createPreparedScoringEnvelope({
    snapshot: trustedSnapshot({
      security: {
        scanCompleted: true,
        sourceTrust: [{ artifactId: "unknown-source", trust: "trusted-primary" }],
        findings: [],
        permissionAnalysis: false,
        negativeTests: false,
      },
    }),
    representation: representation(source.content, [signal]),
    sources: [source],
    evidence: [signal],
    warnings: [],
  }), /exactly one trust classification|supplied sources/);
});

test("v2 report schema rejects forged derived fields", () => {
  const profile = "source-diff-review";
  const report = scoreEvidenceSufficiencyV2(input(profile, assessments(profile, {}), {
    currentValidation: false,
    requestedAction: "durable-write",
    explicitlyAuthorized: true,
  }));
  for (const forged of [
    { ...report, profileHash: hashText("forged-profile") },
    { ...report, scoringSpecHash: hashText("forged-spec") },
    { ...report, target: { ...report.target, targetHash: hashText("forged-target") } },
    { ...report, featureSnapshotHash: hashText("forged-snapshot") },
    {
      ...report,
      featureSnapshot: {
        ...report.featureSnapshot,
        task: { ...report.featureSnapshot.task, request: "forged task" },
      },
    },
    { ...report, representation: { ...report.representation, warningCount: report.representation.warningCount + 1 } },
    {
      ...report,
      rubric: {
        ...report.rubric,
        requiredEvidence: [...report.rubric.requiredEvidence, "forged requirement"],
      },
    },
    { ...report, verdict: "strong" as const },
    { ...report, effectivePercent: 100 },
    { ...report, caps: [] },
    { ...report, groups: report.groups.map((group, index) => index === 0 ? { ...group, weightBps: group.weightBps + 1 } : group) },
    { ...report, autonomousDurableAction: true },
  ]) {
    assert.equal(SufficiencyV2ReportSchema.safeParse(forged).success, false);
  }
});

test("v2 report schema rejects forged gate and cap attribution", () => {
  const profile = "runtime-exception";
  const blocked = scoreEvidenceSufficiencyV2(input(profile, assessments(profile, {}), {
    hardGateSignals: {
      failedIntegrity: true,
      reasons: { "failed-integrity": "Trusted integrity check failed." },
    },
  }));
  assert.equal(SufficiencyV2ReportSchema.safeParse({
    ...blocked,
    hardGates: blocked.hardGates.map((gate) => ({ ...gate, reason: "Forged reason." })),
  }).success, false);
  const capped = scoreEvidenceSufficiencyV2(input(profile, assessments(profile, {}), {
    capSignals: { hasObjectiveOrDecisiveArtifact: false },
  }));
  assert.equal(SufficiencyV2ReportSchema.safeParse({
    ...capped,
    caps: capped.caps.map((cap) => ({ ...cap, reason: "Forged cap reason." })),
  }).success, false);
});

test("v2 rubric levels cannot award credit from empty or repeated requirements", () => {
  const base = {
    version: "bad-rubric-v1",
    profile: "test-failure" as const,
    criterion: "D" as const,
    applicability: "required" as const,
  };
  assert.equal(CriterionRubricSchema.safeParse({
    ...base,
    items: [],
    levels: [250, 500, 750, 1000].map((valuePermille) => ({ valuePermille, requires: [] })),
  }).success, false);
  assert.equal(CriterionRubricSchema.safeParse({
    ...base,
    items: [{ id: "signal", description: "signal", applicability: "required" }],
    levels: [250, 500, 750, 1000].map((valuePermille) => ({ valuePermille, requires: ["signal"] })),
  }).success, false);
});

test("v2 reproduction requires a trusted relationship even when an unrelated command shares the same artifact", () => {
  const source = artifact("combined", "combined.log", "ERROR settlement failed\nnpm run clean", "test-output");
  const report = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot: trustedSnapshot({
      task: {
        request: "Fix the failing test",
        intent: "diagnose",
        intentStatus: "explicit",
        profileSelection: {
          profile: "test-failure",
          candidates: ["test-failure"],
          source: "explicit-profile",
          ambiguous: false,
        },
        audience: null,
        scope: "settlement",
        successCriteria: ["test passes"],
      },
      target: {
        subject: "settlement test",
        repository: null,
        revision: "abcdef1234567890",
        runId: "run-1",
        artifactIds: ["combined"],
        authoritativePaths: [],
      },
    }),
    sources: [source],
    evidence: [
      evidence(source, "ERROR settlement failed", "error-message"),
      evidence(source, "npm run clean", "command"),
    ],
    warnings: [],
  });
  assert.equal(report.criteria.find((criterion) => criterion.criterion === "R")?.lowerPermille, 0);
});

test("v2 semantic assessor cache keys bind scope and deep-freeze requests", async () => {
  const source = artifact("log", "log.txt", "ERROR failed");
  const signal = evidence(source, "ERROR failed", "error-message");
  const requestedItems = [{ criterion: "D" as const, itemId: "d-1" }];
  const base = {
    modelHash: hashText("model"),
    promptHash: hashText("prompt"),
    inputHash: hashText("input"),
    configHash: hashText("config"),
    allowedEvidenceIds: [signal.id],
    requestedItems,
  };
  const cacheKey = semanticAssessmentCacheKey(base);
  const request: FrozenSemanticAssessmentRequest = {
    version: "frozen-semantic-assessor-v2",
    ...base,
    cacheKey,
  };
  const values = new Map<string, unknown>();
  const cache: FrozenSemanticAssessmentCache = {
    get: (key) => values.get(key),
    set: (key, value) => { values.set(key, value); },
  };
  let calls = 0;
  const result = await runFrozenSemanticAssessor({
    cache,
    request,
    assessor: {
      async assess(received) {
        calls += 1;
        assert.ok(Object.isFrozen(received) && Object.isFrozen(received.allowedEvidenceIds)
          && Object.isFrozen(received.requestedItems) && Object.isFrozen(received.requestedItems[0]));
        return {
          cacheKey: received.cacheKey,
          observations: [{
            criterion: "D",
            itemId: "d-1",
            state: "present",
            evidenceIds: [signal.id],
            finding: "Direct evidence is present.",
          }],
        };
      },
    },
  });
  assert.equal(result.observations[0]?.state, "present");
  assert.equal(calls, 1);
  assert.notEqual(cacheKey, semanticAssessmentCacheKey({ ...base, allowedEvidenceIds: [] }));
});

test("v2 provider binds unique evidence identities to exact source bytes and enforces limits", () => {
  const source = artifact("bounded", "bounded.log", "ERROR first\nERROR first");
  const first = evidence(source, "ERROR first", "error-message");
  const secondStart = source.content.lastIndexOf("ERROR first");
  const secondRange = sourceRangeFor(source.content, secondStart, secondStart + "ERROR first".length);
  const second: EvidenceSpan = {
    ...first,
    id: evidenceIdFor(source.id, secondRange, "error-message"),
    range: secondRange,
  };
  const boundedSnapshot = trustedSnapshot({
    target: {
      subject: "bounded source",
      repository: null,
      revision: "abcdef1234567890",
      runId: "run-1",
      artifactIds: ["bounded"],
      authoritativePaths: [],
    },
  });
  const one = scoreDeveloperWorkflowEvidence({
    phase: "prepared", snapshot: boundedSnapshot, sources: [source], evidence: [first], warnings: [],
  });
  const repeated = scoreDeveloperWorkflowEvidence({
    phase: "prepared", snapshot: boundedSnapshot, sources: [source], evidence: [first, second], warnings: [],
  });
  assert.equal(
    repeated.criteria.find((criterion) => criterion.criterion === "D")?.lowerPermille,
    one.criteria.find((criterion) => criterion.criterion === "D")?.lowerPermille,
  );
  const otherText = "ERROR other";
  const otherRange = sourceRangeFor(otherText, 0, otherText.length);
  assert.throws(() => scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot: boundedSnapshot,
    sources: [source],
    evidence: [{
      ...first,
      id: evidenceIdFor(source.id, otherRange, "error-message"),
      range: otherRange,
      content: otherText,
      hash: hashText(otherText),
    }],
    warnings: [],
  }), /Evidence content must match the exact source range/);
  assert.throws(() => scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot: boundedSnapshot,
    sources: Array.from({ length: 33 }, (_, index) => artifact(`source-${index}`, `source-${index}.log`, "ERROR")),
    evidence: [],
    warnings: [],
  }), /Too big/);
});

test("v2 rejects facts outside the prepared envelope and preserves gate-only provenance", () => {
  const source = artifact("validation", "validation.log", "validation passed");
  const resultEvidence = evidence(source, "validation passed", "command");
  const target = {
    subject: "validated target",
    repository: "alluri02/context-overflow",
    revision: "abcdef1234567890",
    runId: "run-1",
    artifactIds: ["validation"],
    authoritativePaths: [],
  };
  const snapshot = trustedSnapshot({
    target,
    validation: {
      status: "passed",
      boundTargetHash: hashScoringSpec(target),
      resultEvidenceIds: [resultEvidence.id],
      negativeTests: false,
    },
    facts: [{
      id: "validated-result",
      criterion: "V",
      level: 1,
      state: "present",
      authority: "validated-attestation",
      evidenceIds: [resultEvidence.id],
      finding: "Validation result is attested.",
    }],
  });
  assert.throws(() => createPreparedScoringEnvelope({
    snapshot,
    representation: representation("", [resultEvidence], { visibleEvidenceIds: [], retrievableEvidenceIds: [] }),
    sources: [source],
    evidence: [resultEvidence],
    warnings: [],
  }), /authorized by the reduced package/);
  const gateSnapshot = trustedSnapshot({
    target,
    security: {
      scanCompleted: true,
      sourceTrust: [{ artifactId: "validation", trust: "trusted-primary" }],
      findings: [{
        code: "secret-sensitive",
        artifactId: "validation",
        evidenceIds: [resultEvidence.id],
        detail: "A secret scanner finding requires quarantine.",
      }],
      permissionAnalysis: false,
      negativeTests: false,
    },
  });
  const gated = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot: gateSnapshot,
    representation: representation(source.content, [resultEvidence]),
    sources: [source],
    evidence: [resultEvidence],
    warnings: [],
  }));
  assert.equal(gated.status, "scored");
  if (gated.status !== "scored") throw new Error("Expected a scored package.");
  assert.ok(gated.report.hardGates[0]?.evidenceIds.includes(resultEvidence.id));
  assert.ok(gated.report.provenance.some((entry) => entry.evidenceId === resultEvidence.id));
});

test("v2 scores distinct validated reductions of the same input from each prepared representation", () => {
  const source = artifact("diff", "src/change.ts", "const oldValue = 1;\nconst newValue = 2;", "diff");
  const diff = evidence(source, "const oldValue = 1;", "diff");
  const code = evidence(source, "const newValue = 2;", "code");
  const snapshot = trustedSnapshot({
    task: {
      request: "Review the change",
      intent: "review",
      intentStatus: "explicit",
      profileSelection: {
        profile: "source-diff-review",
        candidates: ["source-diff-review"],
        source: "explicit-profile",
        ambiguous: false,
      },
      audience: "reviewer",
      scope: "src/change.ts",
      successCriteria: ["review risks"],
    },
    target: {
      subject: "change",
      repository: "alluri02/context-overflow",
      revision: "abcdef1234567890",
      runId: null,
      artifactIds: ["diff"],
      authoritativePaths: [],
    },
    security: {
      scanCompleted: true,
      sourceTrust: [{ artifactId: "diff", trust: "trusted-primary" }],
      findings: [],
      permissionAnalysis: true,
      negativeTests: true,
    },
    facts: [{
      id: "expected-observed",
      criterion: "D",
      level: 3,
      state: "present",
      authority: "pipeline-observed",
      evidenceIds: [diff.id],
      finding: "The before and after forms are present.",
    }],
  });
  const visible = representation(source.content, [diff, code], {
    visibleEvidenceIds: [diff.id, code.id],
    transformations: [],
    mappings: [{ kind: "retained" }],
    restorations: [],
    warnings: [],
  });
  const hidden = representation("const oldValue = 1;", [diff, code], {
    beforePayload: source.content,
    visibleEvidenceIds: [diff.id],
    transformations: [{ kind: "omit-code" }],
    mappings: [{ kind: "omitted" }],
    restorations: [{ transformationId: "restore-1" }],
    warnings: [{ code: "truncated-input" }],
  });
  const visibleEnvelope = createPreparedScoringEnvelope({
    snapshot,
    representation: visible,
    sources: [source],
    evidence: [diff, code],
    warnings: [],
  });
  assert.throws(() => scoreEvidenceProvider({
    ...visibleEnvelope,
    envelopeHash: hashText("forged-envelope"),
  }), /envelope hash/i);
  const beforeResult = scoreEvidenceProvider(visibleEnvelope);
  const afterResult = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot,
    representation: hidden,
    sources: [source],
    evidence: [diff, code],
    warnings: [{ code: "truncated-input", severity: "warning", message: "Prepared view is truncated.", sources: [] }],
  }));
  assert.equal(beforeResult.status, "scored");
  assert.equal(afterResult.status, "scored");
  if (beforeResult.status !== "scored" || afterResult.status !== "scored") throw new Error("Expected prepared scores.");
  const before = beforeResult.report;
  const after = afterResult.report;
  assert.notEqual(before.representationHash, after.representationHash);
  assert.notEqual(before.lineage.sourceSnapshotHash, after.lineage.sourceSnapshotHash);
  assert.ok((after.criteria.find((criterion) => criterion.criterion === "D")?.lowerPermille ?? 1000)
    < (before.criteria.find((criterion) => criterion.criterion === "D")?.lowerPermille ?? 0));
});

test("v2 direct-content facts require visible cited evidence to increase sufficiency", () => {
  const source = artifact(
    "review-source",
    "change.diff",
    "before behavior\nafter behavior\nconst hiddenImplementation = true;\nsemantic closure confirmed",
    "diff",
  );
  const diff = evidence(source, "before behavior\nafter behavior", "diff");
  const hiddenCode = evidence(source, "const hiddenImplementation = true;", "code");
  const visibleAttestation = evidence(source, "semantic closure confirmed", "identifier");
  const snapshotWithFact = (evidenceId: string) => trustedSnapshot({
    task: {
      request: "Review the visible change",
      intent: "review",
      intentStatus: "explicit",
      profileSelection: {
        profile: "source-diff-review",
        candidates: ["source-diff-review"],
        source: "explicit-profile",
        ambiguous: false,
      },
      audience: "reviewer",
      scope: "change.diff",
      successCriteria: ["review the semantic closure"],
    },
    target: {
      subject: "visible change",
      repository: "alluri02/context-overflow",
      revision: "abcdef1234567890",
      runId: null,
      artifactIds: [source.id],
      authoritativePaths: [],
    },
    security: {
      scanCompleted: true,
      sourceTrust: [{ artifactId: source.id, trust: "trusted-primary" }],
      findings: [],
      permissionAnalysis: true,
      negativeTests: true,
    },
    facts: [{
      id: "direct-level-four",
      criterion: "D",
      level: 4,
      state: "present",
      authority: "pipeline-observed",
      evidenceIds: [evidenceId],
      finding: "The decisive implementation evidence is present.",
    }],
  });
  const hiddenResult = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot: snapshotWithFact(hiddenCode.id),
    representation: representation(diff.content, [diff, hiddenCode], {
      beforePayload: source.content,
      visibleEvidenceIds: [diff.id],
      retrievableEvidenceIds: [diff.id, hiddenCode.id],
      transformations: [{ kind: "omit-code" }],
      mappings: [{ kind: "retained" }, { kind: "omitted" }],
    }),
    sources: [source],
    evidence: [diff, hiddenCode],
    warnings: [],
  }));
  const visibleResult = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot: snapshotWithFact(visibleAttestation.id),
    representation: representation(`${diff.content}\n${visibleAttestation.content}`, [diff, visibleAttestation], {
      beforePayload: source.content,
      visibleEvidenceIds: [diff.id, visibleAttestation.id],
      retrievableEvidenceIds: [diff.id, visibleAttestation.id],
      transformations: [{ kind: "omit-code" }],
      mappings: [{ kind: "retained" }, { kind: "omitted" }],
    }),
    sources: [source],
    evidence: [diff, visibleAttestation],
    warnings: [],
  }));
  assert.equal(hiddenResult.status, "scored");
  assert.equal(visibleResult.status, "scored");
  if (hiddenResult.status !== "scored" || visibleResult.status !== "scored") {
    throw new Error("Expected scored prepared packages.");
  }
  const hiddenDirectness = hiddenResult.report.criteria.find((criterion) => criterion.criterion === "D");
  const visibleDirectness = visibleResult.report.criteria.find((criterion) => criterion.criterion === "D");
  assert.equal(hiddenDirectness?.lowerPermille, 750);
  assert.equal(hiddenDirectness?.evidenceIds.includes(hiddenCode.id), false);
  assert.equal(visibleDirectness?.lowerPermille, 1000);
  assert.equal(visibleDirectness?.evidenceIds.includes(visibleAttestation.id), true);
});

test("v2 relevance is not increased by token reduction without trusted reduction-quality facts", () => {
  const source = artifact("source", "source.log", "ERROR failure\nnoise\nnoise");
  const signal = evidence(source, "ERROR failure", "error-message");
  const snapshot = trustedSnapshot({
    target: {
      subject: "failure",
      repository: null,
      revision: "abcdef1234567890",
      runId: "run-1",
      artifactIds: ["source"],
      authoritativePaths: [],
    },
    security: {
      scanCompleted: true,
      sourceTrust: [{ artifactId: "source", trust: "trusted-primary" }],
      findings: [],
      permissionAnalysis: true,
      negativeTests: true,
    },
  });
  const unchanged = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot,
    representation: representation(source.content, [signal]),
    sources: [source],
    evidence: [signal],
    warnings: [],
  }));
  const reduced = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot,
    representation: representation("ERROR failure", [signal], {
      beforePayload: source.content,
      transformations: [{ kind: "removed-irrelevant-text" }],
      mappings: [{ kind: "retained" }, { kind: "omitted" }],
    }),
    sources: [source],
    evidence: [signal],
    warnings: [],
  }));
  assert.equal(unchanged.status, "scored");
  assert.equal(reduced.status, "scored");
  if (unchanged.status !== "scored" || reduced.status !== "scored") throw new Error("Expected prepared scores.");
  assert.equal(
    reduced.report.criteria.find((criterion) => criterion.criterion === "N")?.lowerPermille,
    unchanged.report.criteria.find((criterion) => criterion.criterion === "N")?.lowerPermille,
  );
});

test("v2 can produce a strong actionable result only from fully trusted prepared evidence", () => {
  const source = artifact("validated", "validated.log", "ERROR observed\nvalidation passed", "test-output");
  const signal = evidence(source, "ERROR observed", "error-message");
  const validation = evidence(source, "validation passed", "command");
  const target = {
    subject: "validated test",
    repository: "alluri02/context-overflow",
    revision: "abcdef1234567890",
    runId: "run-1",
    pathCaseSensitivity: "sensitive" as const,
    artifactIds: ["validated"],
    authoritativePaths: [],
  };
  const facts = CRITERIA.flatMap((criterion) => {
    if (criterion === "H") return [];
    const authority = criterion === "I" ? "declared-task" as const
      : criterion === "P" || criterion === "V" || criterion === "T"
        ? "validated-attestation" as const
        : "pipeline-observed" as const;
    return [1, 2, 3, 4].map((level) => ({
      id: `${criterion.toLowerCase()}-fact-${level}`,
      criterion,
      level,
      state: "present" as const,
      authority,
      evidenceIds: authority === "declared-task" ? [] : [criterion === "V" ? validation.id : signal.id],
      finding: `${criterion} level ${level} is established.`,
    }));
  });
  const snapshot = trustedSnapshot({
    task: {
      request: "Fix the validated failing test",
      intent: "diagnose",
      intentStatus: "explicit",
      profileSelection: {
        profile: "test-failure",
        candidates: ["test-failure"],
        source: "explicit-profile",
        ambiguous: false,
      },
      audience: "maintainer",
      scope: "validated test",
      successCriteria: ["all checks pass"],
    },
    target,
    validation: {
      status: "passed",
      boundTargetHash: hashScoringSpec(target),
      resultEvidenceIds: [validation.id],
      negativeTests: true,
    },
    security: {
      scanCompleted: true,
      sourceTrust: [{ artifactId: "validated", trust: "trusted-primary" }],
      findings: [],
      permissionAnalysis: true,
      negativeTests: true,
    },
    action: { requested: "durable-write", explicitlyAuthorized: true },
    facts,
  });
  const result = scoreEvidenceProvider(createPreparedScoringEnvelope({
    snapshot,
    representation: representation(source.content, [signal, validation]),
    sources: [source],
    evidence: [signal, validation],
    warnings: [],
  }));
  assert.equal(result.status, "scored");
  if (result.status !== "scored") throw new Error("Expected a scored package.");
  assert.equal(result.report.composite.percent, 100);
  assert.equal(result.report.effectiveVerdict, "strong");
  assert.equal(result.report.autonomousDurableAction, true);
});
