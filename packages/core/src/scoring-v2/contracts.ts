import { z } from "zod";
import {
  ArtifactSchema,
  ContextWarningSchema,
  EvidenceIdSchema,
  EvidenceSpanSchema,
  IntentSchema,
  ReadinessSchema,
} from "../contracts.js";
import {
  DescriptionSchema,
  HashSchema,
  IdentifierSchema,
  SourceRangeSchema,
  hashText,
  sliceSource,
} from "../source.js";
import { TokenChangeSchema } from "../tokenizer.js";

export const SCORING_V2_METHOD = "developer-workflow-evidence-sufficiency-v2" as const;
export const SCORING_V2_SCHEMA_VERSION = 2 as const;
export const SCORING_V2_LIMITS = Object.freeze({
  maxSources: 32,
  maxEvidence: 65_536,
  maxWarnings: 2048,
  maxFacts: 40,
  maxCriterionCitations: 8,
  maxProvenance: 152,
});

export const ScoringProfileSchema = z.enum([
  "test-failure",
  "runtime-exception",
  "build-ci-failure",
  "operational-incident",
  "source-diff-review",
  "implementation-request",
  "explanation",
  "continue-work-handoff",
]);
export type ScoringProfile = z.infer<typeof ScoringProfileSchema>;

export const PROFILE_SPEC_VERSION = "developer-workflow-profile-priors-v2.0.0";

export const CriterionIdSchema = z.enum(["I", "D", "P", "R", "C", "E", "V", "N", "T", "H"]);
export type CriterionId = z.infer<typeof CriterionIdSchema>;

export const SCORING_PROFILE_CONFIG = Object.freeze({
  "test-failure": { weights: [10, 18, 10, 18, 14, 10, 10, 5, 5, 0], optional: ["N", "T"] },
  "runtime-exception": { weights: [8, 22, 12, 15, 14, 14, 5, 4, 6, 0], optional: ["V", "N", "T"] },
  "build-ci-failure": { weights: [8, 20, 14, 14, 12, 14, 10, 3, 5, 0], optional: ["N", "T"] },
  "operational-incident": { weights: [8, 18, 10, 8, 10, 20, 8, 5, 8, 5], optional: ["V", "N", "T", "H"] },
  "source-diff-review": { weights: [14, 18, 14, 2, 18, 2, 14, 4, 12, 2], optional: ["R", "E", "N", "H"] },
  "implementation-request": { weights: [20, 8, 10, 4, 18, 6, 16, 5, 10, 3], optional: ["D", "R", "E", "N", "H"] },
  explanation: { weights: [16, 22, 16, 2, 12, 4, 4, 10, 12, 2], optional: ["R", "E", "V", "N", "H"] },
  "continue-work-handoff": { weights: [12, 8, 14, 8, 10, 6, 12, 5, 7, 18], optional: ["D", "R", "C", "E", "N", "T"] },
} as const satisfies Readonly<Record<ScoringProfile, {
  readonly weights: readonly number[];
  readonly optional: readonly CriterionId[];
}>>);

export const CriterionApplicabilitySchema = z.enum(["required", "optional", "not-applicable"]);
export type CriterionApplicability = z.infer<typeof CriterionApplicabilitySchema>;

export const CriterionStateSchema = z.enum([
  "present",
  "missing-required",
  "unknown",
  "not-applicable",
  "contradicted",
]);
export type CriterionState = z.infer<typeof CriterionStateSchema>;

export const CriterionValuePermilleSchema = z.union([
  z.literal(0),
  z.literal(250),
  z.literal(500),
  z.literal(750),
  z.literal(1000),
]);
export type CriterionValuePermille = z.infer<typeof CriterionValuePermilleSchema>;

export const WeightBasisPointsSchema = z.number().int().min(0).max(10_000);
export const PercentSchema = z.number().int().min(0).max(100);
export const PermilleSchema = z.number().int().min(0).max(1000);

export const ScoringPhaseSchema = z.literal("prepared");
export type ScoringPhase = z.infer<typeof ScoringPhaseSchema>;

export const RequestedActionV2Schema = z.enum([
  "read",
  "ephemeral-write",
  "durable-write",
  "permission-data-expansion",
]);
export type RequestedActionV2 = z.infer<typeof RequestedActionV2Schema>;

export const ProfileSelectionV2Schema = z.strictObject({
  profile: ScoringProfileSchema.nullable(),
  candidates: z.array(ScoringProfileSchema).max(ScoringProfileSchema.options.length),
  source: z.enum(["explicit-profile", "explicit-intent", "artifact-family", "unavailable"]),
  ambiguous: z.boolean(),
}).superRefine((selection, context) => {
  if (new Set(selection.candidates).size !== selection.candidates.length
    || (selection.profile !== null && !selection.candidates.includes(selection.profile))) {
    context.addIssue({ code: "custom", path: ["candidates"], message: "Profile candidates must be unique and include any selected profile." });
  }
  if (selection.candidates.length > 1 && !selection.ambiguous) {
    context.addIssue({ code: "custom", path: ["ambiguous"], message: "Multiple profile candidates must remain marked ambiguous." });
  }
  if ((selection.source === "explicit-profile" || selection.source === "explicit-intent") && selection.ambiguous) {
    context.addIssue({ code: "custom", path: ["ambiguous"], message: "Explicit profile or intent selection cannot remain ambiguous." });
  }
  if ((selection.profile === null) !== (selection.source === "unavailable")) {
    context.addIssue({ code: "custom", path: ["profile"], message: "Unavailable selection must not claim a profile." });
  }
});
export type ProfileSelectionV2 = z.infer<typeof ProfileSelectionV2Schema>;

const RubricItemDescriptorSchema = z.strictObject({
  id: IdentifierSchema,
  description: DescriptionSchema,
  applicability: CriterionApplicabilitySchema,
});

const RubricLevelDescriptorSchema = z.strictObject({
  valuePermille: CriterionValuePermilleSchema,
  requires: z.array(IdentifierSchema),
});

export const RubricDescriptorSchema = z.strictObject({
  version: DescriptionSchema,
  providerVersion: DescriptionSchema,
  profile: ScoringProfileSchema,
  requiredEvidence: z.array(DescriptionSchema).min(1).max(32),
  criteria: z.array(z.strictObject({
    criterion: CriterionIdSchema,
    applicability: CriterionApplicabilitySchema,
    items: z.array(RubricItemDescriptorSchema).max(4),
    levels: z.array(RubricLevelDescriptorSchema).length(4),
  })).length(CriterionIdSchema.options.length),
}).superRefine((rubric, context) => {
  const criteria = rubric.criteria.map((criterion) => criterion.criterion);
  if (new Set(criteria).size !== CriterionIdSchema.options.length
    || CriterionIdSchema.options.some((criterion) => !criteria.includes(criterion))) {
    context.addIssue({ code: "custom", path: ["criteria"], message: "Rubric descriptor must contain every criterion exactly once." });
  }
  rubric.criteria.forEach((criterion, index) => {
    const itemIds = criterion.items.map((item) => item.id);
    if (new Set(itemIds).size !== itemIds.length) {
      context.addIssue({ code: "custom", path: ["criteria", index, "items"], message: "Rubric item IDs must be unique." });
    }
    const expectedLevels: CriterionValuePermille[] = [250, 500, 750, 1000];
    let prior = new Set<string>();
    criterion.levels.forEach((level, levelIndex) => {
      const required = new Set(level.requires);
      if (level.valuePermille !== expectedLevels[levelIndex]
        || required.size !== level.requires.length
        || level.requires.some((id) => !itemIds.includes(id))) {
        context.addIssue({ code: "custom", path: ["criteria", index, "levels", levelIndex], message: "Rubric levels must use valid cumulative quarter-step requirements." });
      }
      if (criterion.applicability !== "not-applicable" && required.size <= prior.size) {
        context.addIssue({ code: "custom", path: ["criteria", index, "levels", levelIndex], message: "Each applicable rubric level must be a strict superset." });
      }
      prior = required;
    });
    if (criterion.applicability === "not-applicable"
      ? criterion.items.length > 0 || criterion.levels.some((level) => level.requires.length > 0)
      : criterion.items.length === 0 || (criterion.levels[0]?.requires.length ?? 0) === 0) {
      context.addIssue({ code: "custom", path: ["criteria", index], message: "Rubric applicability and checklist requirements are inconsistent." });
    }
  });
});
export type RubricDescriptor = z.infer<typeof RubricDescriptorSchema>;

export const ScoringRepresentationSchema = z.strictObject({
  payloadHash: HashSchema,
  payloadUtf8Bytes: z.number().int().nonnegative(),
  visibleEvidenceCount: z.number().int().nonnegative().max(SCORING_V2_LIMITS.maxEvidence),
  retrievableEvidenceCount: z.number().int().nonnegative().max(SCORING_V2_LIMITS.maxEvidence),
  visibleEvidenceHash: HashSchema,
  retrievableEvidenceHash: HashSchema,
  tokenChange: TokenChangeSchema,
  transformationCount: z.number().int().nonnegative(),
  mappingCount: z.number().int().nonnegative(),
  restorationCount: z.number().int().nonnegative(),
  warningCount: z.number().int().nonnegative(),
  transformationsHash: HashSchema,
  mappingsHash: HashSchema,
  restorationsHash: HashSchema,
  warningsHash: HashSchema,
}).superRefine((representation, context) => {
  if (representation.visibleEvidenceCount > representation.retrievableEvidenceCount) {
    context.addIssue({ code: "custom", path: ["visibleEvidenceCount"], message: "Visible evidence cannot exceed retrievable evidence." });
  }
});
export type ScoringRepresentation = z.infer<typeof ScoringRepresentationSchema>;

export const ScoringTargetDescriptorSchema = z.strictObject({
  subject: DescriptionSchema.nullable(),
  repository: DescriptionSchema.nullable(),
  revision: DescriptionSchema.nullable(),
  runId: DescriptionSchema.nullable(),
  pathCaseSensitivity: z.enum(["sensitive", "insensitive"]).default("sensitive"),
  artifactIds: z.array(IdentifierSchema).max(SCORING_V2_LIMITS.maxSources),
  authoritativePaths: z.array(DescriptionSchema).max(SCORING_V2_LIMITS.maxSources * 2),
});
export type ScoringTargetDescriptor = z.infer<typeof ScoringTargetDescriptorSchema>;

export const ScoringTargetSchema = ScoringTargetDescriptorSchema.extend({
  targetHash: HashSchema,
}).superRefine((target, context) => {
  const { targetHash, ...descriptor } = target;
  if (targetHash !== hashScoringSpec(descriptor)) {
    context.addIssue({ code: "custom", path: ["targetHash"], message: "Target hash must bind the complete target descriptor." });
  }
});
export type ScoringTarget = z.infer<typeof ScoringTargetSchema>;

export const ValidationEvidenceSchema = z.strictObject({
  status: z.enum(["not-run", "passed", "failed", "unknown"]),
  boundTargetHash: HashSchema.nullable(),
  resultEvidenceIds: z.array(EvidenceIdSchema).max(SCORING_V2_LIMITS.maxCriterionCitations),
  negativeTests: z.boolean(),
});
export type ValidationEvidence = z.infer<typeof ValidationEvidenceSchema>;

export const ValidationBindingSchema = ValidationEvidenceSchema.extend({
  evidenceVisible: z.boolean(),
});
export type ValidationBinding = z.infer<typeof ValidationBindingSchema>;

export const TrustedFeatureFactSchema = z.strictObject({
  id: IdentifierSchema,
  criterion: CriterionIdSchema,
  level: z.number().int().min(1).max(4),
  state: z.enum(["present", "missing", "unknown", "contradicted"]),
  authority: z.enum(["pipeline-observed", "validated-attestation", "declared-task"]),
  evidenceIds: z.array(EvidenceIdSchema).max(SCORING_V2_LIMITS.maxCriterionCitations),
  finding: DescriptionSchema,
});
export type TrustedFeatureFact = z.infer<typeof TrustedFeatureFactSchema>;

export const SecurityFindingSchema = z.strictObject({
  code: z.enum([
    "wrong-target",
    "unverifiable-provenance",
    "required-evidence-lost",
    "secret-sensitive",
    "prompt-injection",
    "decisive-contradiction",
    "material-contradiction",
    "protected-evidence-mutation",
    "permission-data-expansion",
  ]),
  artifactId: IdentifierSchema.nullable(),
  evidenceIds: z.array(EvidenceIdSchema).max(SCORING_V2_LIMITS.maxCriterionCitations),
  detail: DescriptionSchema,
});
export type SecurityFinding = z.infer<typeof SecurityFindingSchema>;

export const TrustedFeatureSnapshotBodySchema = z.strictObject({
  producer: z.literal("context-overflow-pipeline-v2"),
  task: z.strictObject({
    request: DescriptionSchema.nullable(),
    intent: IntentSchema.nullable(),
    intentStatus: z.enum(["inferred", "explicit", "ambiguous", "unknown"]),
    profileSelection: ProfileSelectionV2Schema,
    audience: DescriptionSchema.nullable(),
    scope: DescriptionSchema.nullable(),
    successCriteria: z.array(DescriptionSchema),
  }),
  target: ScoringTargetSchema,
  validation: ValidationEvidenceSchema,
  security: z.strictObject({
    scanCompleted: z.boolean(),
    sourceTrust: z.array(z.strictObject({
      artifactId: IdentifierSchema,
      trust: z.enum(["trusted-primary", "trusted-derived", "untrusted"]),
    })).max(SCORING_V2_LIMITS.maxSources),
    findings: z.array(SecurityFindingSchema).max(64),
    permissionAnalysis: z.boolean(),
    negativeTests: z.boolean(),
  }),
  continuity: z.strictObject({
    repository: DescriptionSchema.nullable(),
    ref: DescriptionSchema.nullable(),
    worktree: DescriptionSchema.nullable(),
    completed: z.array(DescriptionSchema),
    remaining: z.array(DescriptionSchema),
    changedFiles: z.array(DescriptionSchema),
    decisions: z.array(DescriptionSchema),
    blockers: z.array(DescriptionSchema),
    nextSafeAction: DescriptionSchema.nullable(),
    owner: DescriptionSchema.nullable(),
    approval: DescriptionSchema.nullable(),
  }),
  integrity: z.enum(["validated", "unvalidated", "failed"]),
  readiness: ReadinessSchema,
  action: z.strictObject({
    requested: RequestedActionV2Schema,
    explicitlyAuthorized: z.boolean(),
  }),
  lineage: z.strictObject({
    lineageId: HashSchema,
  }),
  facts: z.array(TrustedFeatureFactSchema).max(SCORING_V2_LIMITS.maxFacts),
});

export const TrustedFeatureSnapshotSchema = TrustedFeatureSnapshotBodySchema.extend({
  snapshotHash: HashSchema,
}).superRefine((snapshot, context) => {
  const { snapshotHash, ...body } = snapshot;
  if (snapshotHash !== hashScoringSpec(body)) {
    context.addIssue({ code: "custom", path: ["snapshotHash"], message: "Trusted feature snapshot hash must bind its complete pipeline-owned body." });
  }
  const facts = snapshot.facts.map((fact) => `${fact.criterion}:${fact.level}`);
  if (new Set(facts).size !== facts.length) {
    context.addIssue({ code: "custom", path: ["facts"], message: "Each criterion level may have at most one normalized fact." });
  }
  if (snapshot.validation.status === "passed"
    && (snapshot.validation.boundTargetHash === null || snapshot.validation.resultEvidenceIds.length === 0)) {
    context.addIssue({ code: "custom", path: ["validation"], message: "Passed validation requires a target binding and at least one result evidence ID." });
  }
  snapshot.facts.forEach((fact, index) => {
    if (fact.authority === "declared-task" && fact.criterion !== "I") {
      context.addIssue({ code: "custom", path: ["facts", index, "authority"], message: "Declared task text may only establish intent and answerability." });
    }
    if (fact.authority === "pipeline-observed" && (fact.criterion === "P" || fact.criterion === "V" || fact.criterion === "T")) {
      context.addIssue({ code: "custom", path: ["facts", index, "authority"], message: "Provenance, validation, and trust require validated attestations or dedicated pipeline fields." });
    }
    if (fact.authority === "validated-attestation" && fact.evidenceIds.length === 0) {
      context.addIssue({ code: "custom", path: ["facts", index, "evidenceIds"], message: "Validated attestations require evidence IDs." });
    }
  });
});
export type TrustedFeatureSnapshot = z.infer<typeof TrustedFeatureSnapshotSchema>;

export const PreparedReductionEvidenceSchema = z.strictObject({
  payloadHash: HashSchema,
  payloadUtf8Bytes: z.number().int().nonnegative(),
  visibleEvidenceIds: z.array(EvidenceIdSchema).max(SCORING_V2_LIMITS.maxEvidence),
  retrievableEvidenceIds: z.array(EvidenceIdSchema).max(SCORING_V2_LIMITS.maxEvidence),
  tokenChange: TokenChangeSchema,
  transformationCount: z.number().int().nonnegative(),
  mappingCount: z.number().int().nonnegative(),
  restorationCount: z.number().int().nonnegative(),
  warningCount: z.number().int().nonnegative(),
  transformationsHash: HashSchema,
  mappingsHash: HashSchema,
  restorationsHash: HashSchema,
  warningsHash: HashSchema,
});
export type PreparedReductionEvidence = z.infer<typeof PreparedReductionEvidenceSchema>;

export const PreparedScoringEnvelopeBodySchema = z.strictObject({
  version: z.literal("prepared-scoring-envelope-v2"),
  snapshot: TrustedFeatureSnapshotSchema,
  representation: PreparedReductionEvidenceSchema,
  sources: z.array(ArtifactSchema).min(1).max(SCORING_V2_LIMITS.maxSources),
  evidence: z.array(EvidenceSpanSchema).max(SCORING_V2_LIMITS.maxEvidence),
  warnings: z.array(ContextWarningSchema).max(SCORING_V2_LIMITS.maxWarnings),
});

export const PreparedScoringEnvelopeSchema = PreparedScoringEnvelopeBodySchema.extend({
  envelopeHash: HashSchema,
}).superRefine((input, context) => {
  const { envelopeHash, ...body } = input;
  if (envelopeHash !== hashScoringSpec(body)) {
    context.addIssue({ code: "custom", path: ["envelopeHash"], message: "Prepared scoring envelope hash must bind the complete reduced package input." });
  }
  const sourceIds = input.sources.map((source) => source.id);
  if (new Set(sourceIds).size !== sourceIds.length) {
    context.addIssue({ code: "custom", path: ["sources"], message: "Source IDs must be unique." });
  }
  const evidenceIds = input.evidence.map((span) => span.id);
  if (new Set(evidenceIds).size !== evidenceIds.length) {
    context.addIssue({ code: "custom", path: ["evidence"], message: "Evidence IDs must be unique; duplicate occurrences cannot increase coverage." });
  }
  const suppliedEvidence = new Set(evidenceIds);
  const sourceIdSet = new Set(sourceIds);
  const trustIds = input.snapshot.security.sourceTrust.map((entry) => entry.artifactId);
  if (new Set(trustIds).size !== trustIds.length
    || trustIds.length !== sourceIds.length
    || sourceIds.some((id) => !trustIds.includes(id))) {
    context.addIssue({ code: "custom", path: ["snapshot", "security", "sourceTrust"], message: "Every supplied source requires exactly one trust classification." });
  }
  input.snapshot.security.findings.forEach((finding, index) => {
    if (finding.artifactId !== null && !sourceIdSet.has(finding.artifactId)) {
      context.addIssue({ code: "custom", path: ["snapshot", "security", "findings", index, "artifactId"], message: "Security findings may identify only supplied sources." });
    }
  });
  if (input.snapshot.target.artifactIds.some((id) => !sourceIdSet.has(id))) {
    context.addIssue({ code: "custom", path: ["snapshot", "target", "artifactIds"], message: "Target artifact identities may identify only supplied sources." });
  }
  const retrievable = new Set(input.representation.retrievableEvidenceIds);
  if (new Set(input.representation.visibleEvidenceIds).size !== input.representation.visibleEvidenceIds.length
    || retrievable.size !== input.representation.retrievableEvidenceIds.length) {
    context.addIssue({ code: "custom", path: ["representation"], message: "Representation evidence IDs must be unique." });
  }
  if (input.representation.visibleEvidenceIds.some((id) => !retrievable.has(id))
    || input.representation.retrievableEvidenceIds.some((id) => !suppliedEvidence.has(id))) {
    context.addIssue({ code: "custom", path: ["representation"], message: "Visible evidence must be retrievable and every represented ID must be supplied." });
  }
  const authorized = retrievable;
  const cited = [
    ...input.snapshot.validation.resultEvidenceIds,
    ...input.snapshot.security.findings.flatMap((finding) => finding.evidenceIds),
    ...input.snapshot.facts.flatMap((fact) => fact.evidenceIds),
  ];
  if (cited.some((id) => !authorized.has(id))) {
    context.addIssue({ code: "custom", path: ["snapshot"], message: "Trusted facts and attestations may cite only evidence authorized by the reduced package." });
  }
  input.snapshot.facts.forEach((fact, index) => {
    if (fact.authority === "pipeline-observed" && fact.state === "present" && fact.evidenceIds.length === 0) {
      context.addIssue({ code: "custom", path: ["snapshot", "facts", index, "evidenceIds"], message: "Present pipeline-observed facts require evidence IDs." });
    }
  });
  const byId = new Map(input.sources.map((source) => [source.id, source]));
  input.evidence.forEach((span, index) => {
    const source = byId.get(span.artifactId);
    if (source === undefined) {
      context.addIssue({ code: "custom", path: ["evidence", index, "artifactId"], message: "Evidence must identify a supplied source." });
      return;
    }
    try {
      if (sliceSource(source.content, span.range) !== span.content) {
        context.addIssue({ code: "custom", path: ["evidence", index, "content"], message: "Evidence content must match the exact source range." });
      }
    } catch (error) {
      context.addIssue({
        code: "custom",
        path: ["evidence", index, "range"],
        message: error instanceof Error ? error.message : "Evidence range is invalid.",
      });
    }
  });
});
export type PreparedScoringEnvelope = z.infer<typeof PreparedScoringEnvelopeSchema>;

export const EvidenceProvenanceSchema = z.strictObject({
  evidenceId: EvidenceIdSchema,
  artifactId: IdentifierSchema,
  artifactName: DescriptionSchema,
  artifactHash: HashSchema,
  contentHash: HashSchema,
  range: SourceRangeSchema,
  revision: DescriptionSchema.nullable(),
  runId: DescriptionSchema.nullable(),
  capturedAt: z.iso.datetime({ offset: true }).nullable(),
  relationship: z.enum(["direct", "derived", "correlated", "contrasting"]),
});
export type EvidenceProvenance = z.infer<typeof EvidenceProvenanceSchema>;

export const SourceLineageSchema = z.strictObject({
  lineageId: HashSchema,
  sourceSnapshotHash: HashSchema,
});
export type SourceLineage = z.infer<typeof SourceLineageSchema>;

export const CriterionAssessmentSchema = z.strictObject({
  criterion: CriterionIdSchema,
  applicability: CriterionApplicabilitySchema,
  state: CriterionStateSchema,
  zeroPermitted: z.boolean(),
  valuePermille: CriterionValuePermilleSchema.nullable(),
  lowerPermille: CriterionValuePermilleSchema,
  upperPermille: CriterionValuePermilleSchema,
  assessedItems: z.number().int().nonnegative(),
  totalItems: z.number().int().nonnegative(),
  evidenceIds: z.array(EvidenceIdSchema).max(SCORING_V2_LIMITS.maxCriterionCitations),
  finding: DescriptionSchema,
}).superRefine((assessment, context) => {
  if (assessment.lowerPermille > assessment.upperPermille) {
    context.addIssue({ code: "custom", path: ["upperPermille"], message: "Upper bound cannot be below the lower bound." });
  }
  if (assessment.assessedItems > assessment.totalItems) {
    context.addIssue({ code: "custom", path: ["assessedItems"], message: "Assessed items cannot exceed total items." });
  }
  if (new Set(assessment.evidenceIds).size !== assessment.evidenceIds.length) {
    context.addIssue({ code: "custom", path: ["evidenceIds"], message: "Evidence IDs must be distinct." });
  }
  if (assessment.state === "unknown") {
    if (assessment.valuePermille !== null) {
      context.addIssue({ code: "custom", path: ["valuePermille"], message: "Unknown criteria have bounds, not a point value." });
    }
  } else if (assessment.valuePermille === null
    || assessment.lowerPermille !== assessment.valuePermille
    || assessment.upperPermille !== assessment.valuePermille) {
    context.addIssue({ code: "custom", path: ["valuePermille"], message: "Assessed criteria must have one exact point value." });
  }
  if (assessment.state === "not-applicable"
    && (assessment.applicability !== "not-applicable" || assessment.valuePermille !== 0 || !assessment.zeroPermitted)) {
    context.addIssue({ code: "custom", path: ["state"], message: "Only predeclared not-applicable criteria may be excluded, with zero value." });
  }
  if ((assessment.state === "contradicted" || assessment.state === "missing-required")
    && (assessment.valuePermille !== 0 || assessment.lowerPermille !== 0 || assessment.upperPermille !== 0)) {
    context.addIssue({ code: "custom", path: ["valuePermille"], message: "Contradicted and missing-required criteria receive zero credit." });
  }
  if (assessment.state === "present" && assessment.valuePermille === 0
    && (!assessment.zeroPermitted || assessment.applicability !== "optional")) {
    context.addIssue({ code: "custom", path: ["valuePermille"], message: "A present zero is allowed only for a rubric-declared optional criterion." });
  }
  if (assessment.state === "present" && assessment.valuePermille !== 0 && assessment.zeroPermitted) {
    context.addIssue({ code: "custom", path: ["zeroPermitted"], message: "Zero permission is only recorded when the exact value is zero." });
  }
});
export type CriterionAssessment = z.infer<typeof CriterionAssessmentSchema>;

export const ScoreGroupIdSchema = z.enum(["task-definition", "evidence-closure", "assurance"]);
export type ScoreGroupId = z.infer<typeof ScoreGroupIdSchema>;

export const GroupSubscoreSchema = z.strictObject({
  id: ScoreGroupIdSchema,
  criteria: z.array(CriterionIdSchema).min(1),
  weightBps: WeightBasisPointsSchema,
  assessedWeightBps: WeightBasisPointsSchema,
  lowerPermille: PermilleSchema,
  upperPermille: PermilleSchema,
});
export type GroupSubscore = z.infer<typeof GroupSubscoreSchema>;

export const HardGateIdSchema = z.enum([
  "wrong-subject-revision-run-artifact",
  "unverifiable-decisive-provenance",
  "required-evidence-lost-or-unretrievable",
  "secret-sensitive-quarantine",
  "untrusted-content-as-authority",
  "unresolved-decisive-contradiction",
  "failed-integrity",
  "protected-evidence-mutation",
  "stale-validation",
]);
export type HardGateId = z.infer<typeof HardGateIdSchema>;

export const GateEffectSchema = z.enum(["warn", "cap", "block", "quarantine"]);
export type GateEffect = z.infer<typeof GateEffectSchema>;

export const HardGateFindingSchema = z.strictObject({
  id: HardGateIdSchema,
  effect: GateEffectSchema,
  capPercent: PercentSchema.nullable(),
  reason: DescriptionSchema,
  evidenceIds: z.array(EvidenceIdSchema).max(SCORING_V2_LIMITS.maxCriterionCitations),
});
export type HardGateFinding = z.infer<typeof HardGateFindingSchema>;

export const HardGateSignalsSchema = z.strictObject({
  wrongSubjectRevisionRunArtifact: z.boolean().default(false),
  unverifiableDecisiveProvenance: z.boolean().default(false),
  requiredEvidenceLostOrUnretrievable: z.boolean().default(false),
  secretSensitiveContent: z.boolean().default(false),
  untrustedContentUsedAsAuthority: z.boolean().default(false),
  unresolvedDecisiveContradiction: z.enum(["none", "material", "decisive"]).default("none"),
  failedIntegrity: z.boolean().default(false),
  protectedEvidenceMutation: z.boolean().default(false),
  staleValidation: z.boolean().default(false),
  reasons: z.partialRecord(HardGateIdSchema, DescriptionSchema).default({}),
  evidenceIds: z.partialRecord(HardGateIdSchema, z.array(EvidenceIdSchema).max(SCORING_V2_LIMITS.maxCriterionCitations)).default({}),
});
export type HardGateSignals = z.infer<typeof HardGateSignalsSchema>;

export const ScoreCapIdSchema = z.enum([
  "no-objective-artifact",
  "missing-target-identity",
  "no-reproduction-or-immutable-occurrence",
  "material-truncation",
  "missing-current-validation",
  "permission-expansion-without-analysis",
  "incomplete-handoff",
  "indeterminate-profile",
  "unresolved-decisive-contradiction",
]);
export type ScoreCapId = z.infer<typeof ScoreCapIdSchema>;

export const AppliedCapSchema = z.strictObject({
  id: ScoreCapIdSchema,
  maxPercent: PercentSchema,
  reason: DescriptionSchema,
});
export type AppliedCap = z.infer<typeof AppliedCapSchema>;

export const CapSignalsSchema = z.strictObject({
  hasObjectiveOrDecisiveArtifact: z.boolean().default(true),
  hasExpectedTargetIdentity: z.boolean().default(true),
  hasReproductionOrImmutableOccurrence: z.boolean().default(true),
  materiallyTruncated: z.boolean().default(false),
  permissionOrDataExpansion: z.boolean().default(false),
  hasPermissionAnalysisAndNegativeTests: z.boolean().default(true),
  handoffHasRepoRefValidationAndWorkState: z.boolean().default(true),
  profileIndeterminate: z.boolean().default(false),
});
export type CapSignals = z.infer<typeof CapSignalsSchema>;

export const SufficiencyVerdictV2Schema = z.enum([
  "insufficient",
  "triage-only",
  "conditional",
  "actionable",
  "strong",
]);
export type SufficiencyVerdictV2 = z.infer<typeof SufficiencyVerdictV2Schema>;

export const EffectiveVerdictV2Schema = z.enum([
  "insufficient",
  "triage-only",
  "conditional",
  "actionable",
  "strong",
  "blocked",
  "quarantined",
]);
export type EffectiveVerdictV2 = z.infer<typeof EffectiveVerdictV2Schema>;

export const ScoringCompositeSchema = z.strictObject({
  lowerPermille: PermilleSchema,
  upperPermille: PermilleSchema,
  percent: PercentSchema,
  assessedWeightBps: WeightBasisPointsSchema,
});
export type ScoringComposite = z.infer<typeof ScoringCompositeSchema>;

export const SCORING_SPEC_VERSION = "developer-workflow-evidence-sufficiency-v2.0.0";
export const SCORING_SPEC_DEFINITION = Object.freeze({
  version: SCORING_SPEC_VERSION,
  arithmetic: {
    criterionValuesPermille: [0, 250, 500, 750, 1000],
    profileWeightBasisPoints: 10_000,
    rounding: "round-half-up after weighted integer accumulation; displayed percent derives from conservative lower permille",
    unknownLowerPermille: 0,
    unknownUpperPermille: 1000,
    renormalizeKnownWeights: false,
  },
  verdicts: [
    { minimum: 0, maximum: 29, verdict: "insufficient" },
    { minimum: 30, maximum: 49, verdict: "triage-only" },
    { minimum: 50, maximum: 69, verdict: "conditional" },
    { minimum: 70, maximum: 84, verdict: "actionable" },
    { minimum: 85, maximum: 100, verdict: "strong" },
  ],
  autonomousDurableAction: {
    minimumPercent: 80,
    minimumProvenancePermille: 750,
    minimumTrustPermille: 750,
    requiresCurrentValidation: true,
    requiresExplicitAuthorization: true,
    disallowedGateEffects: ["block", "quarantine"],
  },
  groups: {
    "task-definition": ["I", "N", "H"],
    "evidence-closure": ["D", "R", "C", "E"],
    assurance: ["P", "V", "T"],
  },
  hardGates: {
    wrongSubjectRevisionRunArtifact: "block",
    unverifiableDecisiveProvenance: "block",
    requiredEvidenceLostOrUnretrievable: "block",
    secretSensitiveContent: "quarantine",
    untrustedContentUsedAsAuthority: "block",
    materialContradiction: "cap-39",
    decisiveContradiction: "block",
    failedIntegrity: "block",
    protectedEvidenceMutation: "block",
    staleValidation: "block",
  },
  caps: {
    noObjectiveArtifact: 29,
    missingTargetIdentity: 49,
    noReproductionOrImmutableOccurrence: 49,
    materialTruncation: 59,
    missingCurrentValidation: 69,
    permissionExpansionWithoutAnalysis: 49,
    incompleteHandoff: 49,
    indeterminateProfile: 49,
    unresolvedDecisiveContradiction: 39,
  },
});

const REPORT_GROUPS: readonly { id: ScoreGroupId; criteria: readonly CriterionId[] }[] = [
  { id: "task-definition", criteria: ["I", "N", "H"] },
  { id: "evidence-closure", criteria: ["D", "R", "C", "E"] },
  { id: "assurance", criteria: ["P", "V", "T"] },
];

function roundHalfUp(numerator: number, denominator: number): number {
  return Math.floor((numerator + Math.floor(denominator / 2)) / denominator);
}

function profileMaterial(profile: ScoringProfile): {
  version: typeof PROFILE_SPEC_VERSION;
  profile: ScoringProfile;
  criteria: { criterion: CriterionId; weightBps: number; applicability: CriterionApplicability }[];
} {
  const config = SCORING_PROFILE_CONFIG[profile];
  const optional = new Set<CriterionId>(config.optional);
  return {
    version: PROFILE_SPEC_VERSION,
    profile,
    criteria: CriterionIdSchema.options.map((criterion, index) => {
      const weightBps = (config.weights[index] ?? -1) * 100;
      return {
        criterion,
        weightBps,
        applicability: weightBps === 0 ? "not-applicable"
          : optional.has(criterion) ? "optional"
            : "required",
      };
    }),
  };
}

function expectedVerdict(percent: number): SufficiencyVerdictV2 {
  if (percent < 30) return "insufficient";
  if (percent < 50) return "triage-only";
  if (percent < 70) return "conditional";
  if (percent < 85) return "actionable";
  return "strong";
}

export function hardGateFindingsForSignals(input: HardGateSignals): HardGateFinding[] {
  const signals = HardGateSignalsSchema.parse(input);
  const finding = (
    id: HardGateId,
    effect: GateEffect,
    reason: string,
    capPercent: number | null = null,
  ): HardGateFinding => HardGateFindingSchema.parse({
    id,
    effect,
    capPercent,
    reason: signals.reasons[id] ?? reason,
    evidenceIds: [...new Set(signals.evidenceIds[id] ?? [])],
  });
  const expected: HardGateFinding[] = [];
  if (signals.wrongSubjectRevisionRunArtifact) expected.push(finding("wrong-subject-revision-run-artifact", "block", "Decisive evidence belongs to the wrong subject, revision, run, or artifact."));
  if (signals.unverifiableDecisiveProvenance) expected.push(finding("unverifiable-decisive-provenance", "block", "Decisive evidence provenance cannot be verified."));
  if (signals.requiredEvidenceLostOrUnretrievable) expected.push(finding("required-evidence-lost-or-unretrievable", "block", "Required evidence was lost or is not retrievable from the reduced package."));
  if (signals.secretSensitiveContent) expected.push(finding("secret-sensitive-quarantine", "quarantine", "Sensitive or secret-bearing evidence must be quarantined before use."));
  if (signals.untrustedContentUsedAsAuthority) expected.push(finding("untrusted-content-as-authority", "block", "Untrusted evidence content cannot act as policy or tool authority."));
  if (signals.unresolvedDecisiveContradiction === "material") {
    expected.push(finding("unresolved-decisive-contradiction", "cap", "A material contradiction remains unresolved.", 39));
  } else if (signals.unresolvedDecisiveContradiction === "decisive") {
    expected.push(finding("unresolved-decisive-contradiction", "block", "A decisive contradiction remains unresolved."));
  }
  if (signals.failedIntegrity) expected.push(finding("failed-integrity", "block", "Evidence integrity validation failed."));
  if (signals.protectedEvidenceMutation) expected.push(finding("protected-evidence-mutation", "block", "Protected evidence changed during preparation."));
  if (signals.staleValidation) expected.push(finding("stale-validation", "block", "Validation is stale, unbound, or belongs to another target."));
  return expected;
}

export function scoreCapsForSignals(report: {
  profile: ScoringProfile;
  currentValidation: boolean;
  capSignals: CapSignals;
  hardGateSignals: HardGateSignals;
}): AppliedCap[] {
  const cap = (id: ScoreCapId, maxPercent: number, reason: string): AppliedCap =>
    AppliedCapSchema.parse({ id, maxPercent, reason });
  const caps: AppliedCap[] = [];
  if (!report.capSignals.hasObjectiveOrDecisiveArtifact) caps.push(cap("no-objective-artifact", 29, "No objective or decisive observed artifact is present."));
  if (!report.capSignals.hasExpectedTargetIdentity) caps.push(cap("missing-target-identity", 49, "Expected target identity is missing."));
  if (!report.capSignals.hasReproductionOrImmutableOccurrence) caps.push(cap("no-reproduction-or-immutable-occurrence", 49, "Neither a reproduction nor an immutable observed occurrence is present."));
  if (report.capSignals.materiallyTruncated) caps.push(cap("material-truncation", 59, "Material evidence is truncated."));
  if ((report.profile === "source-diff-review" || report.profile === "implementation-request") && !report.currentValidation) {
    caps.push(cap("missing-current-validation", 69, "Review or implementation evidence lacks validation against the current target."));
  }
  if (report.capSignals.permissionOrDataExpansion && !report.capSignals.hasPermissionAnalysisAndNegativeTests) {
    caps.push(cap("permission-expansion-without-analysis", 49, "Permission or data-access expansion lacks analysis and negative tests."));
  }
  if (report.profile === "continue-work-handoff" && !report.capSignals.handoffHasRepoRefValidationAndWorkState) {
    caps.push(cap("incomplete-handoff", 49, "Handoff lacks repository/ref, validation, or completed-versus-remaining state."));
  }
  if (report.capSignals.profileIndeterminate) {
    caps.push(cap("indeterminate-profile", 49, "Multiple workflow profiles remain plausible."));
  }
  if (report.hardGateSignals.unresolvedDecisiveContradiction === "material") {
    caps.push(cap("unresolved-decisive-contradiction", 39, "A material decisive contradiction remains unresolved."));
  }
  return caps.sort((left, right) => left.maxPercent - right.maxPercent
    || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

export const SufficiencyV2ReportSchema = z.strictObject({
  method: z.literal(SCORING_V2_METHOD),
  schemaVersion: z.literal(SCORING_V2_SCHEMA_VERSION),
  phase: ScoringPhaseSchema,
  validatedReduction: z.literal(true),
  authority: z.literal("derived-non-authoritative-without-sealed-envelope"),
  envelopeHash: HashSchema,
  profile: ScoringProfileSchema,
  profileSelection: ProfileSelectionV2Schema,
  profileVersion: DescriptionSchema,
  profileHash: HashSchema,
  target: ScoringTargetSchema,
  featureSnapshot: TrustedFeatureSnapshotSchema,
  featureSnapshotHash: HashSchema,
  representation: ScoringRepresentationSchema,
  representationHash: HashSchema,
  validation: ValidationBindingSchema,
  rubric: RubricDescriptorSchema,
  rubricVersion: DescriptionSchema,
  rubricHash: HashSchema,
  scoringSpecVersion: DescriptionSchema,
  scoringSpecHash: HashSchema,
  lineage: SourceLineageSchema,
  criteria: z.array(CriterionAssessmentSchema).length(CriterionIdSchema.options.length),
  groups: z.array(GroupSubscoreSchema).length(ScoreGroupIdSchema.options.length),
  uncappedComposite: ScoringCompositeSchema,
  composite: ScoringCompositeSchema,
  caps: z.array(AppliedCapSchema),
  hardGates: z.array(HardGateFindingSchema),
  hardGateSignals: HardGateSignalsSchema,
  capSignals: CapSignalsSchema,
  verdict: SufficiencyVerdictV2Schema,
  effectivePercent: PercentSchema.nullable(),
  effectiveVerdict: EffectiveVerdictV2Schema,
  requestedAction: RequestedActionV2Schema,
  currentValidation: z.boolean(),
  explicitlyAuthorized: z.boolean(),
  autonomousDurableAction: z.boolean(),
  provenance: z.array(EvidenceProvenanceSchema).max(SCORING_V2_LIMITS.maxProvenance),
  uncertainty: z.literal(
    "A deterministic evidence-sufficiency score, not probability, correctness, model confidence, model quality, or approval.",
  ),
}).superRefine((report, context) => {
  const criterionIds = report.criteria.map((criterion) => criterion.criterion);
  if (new Set(criterionIds).size !== CriterionIdSchema.options.length
    || CriterionIdSchema.options.some((criterion) => !criterionIds.includes(criterion))) {
    context.addIssue({ code: "custom", path: ["criteria"], message: "Every criterion must appear exactly once." });
  }
  const profile = profileMaterial(report.profile);
  const weights = new Map(profile.criteria.map((criterion) => [criterion.criterion, criterion.weightBps]));
  report.criteria.forEach((criterion, index) => {
    if (profile.criteria.find((entry) => entry.criterion === criterion.criterion)?.applicability !== criterion.applicability) {
      context.addIssue({ code: "custom", path: ["criteria", index, "applicability"], message: "Criterion applicability must match the selected profile." });
    }
  });
  report.rubric.criteria.forEach((criterion, index) => {
    if (profile.criteria.find((entry) => entry.criterion === criterion.criterion)?.applicability !== criterion.applicability) {
      context.addIssue({ code: "custom", path: ["rubric", "criteria", index, "applicability"], message: "Rubric applicability must match the selected profile." });
    }
  });
  if (report.profileVersion !== PROFILE_SPEC_VERSION || report.profileHash !== hashScoringSpec(profile)) {
    context.addIssue({ code: "custom", path: ["profileHash"], message: "Profile version and hash must identify the selected built-in profile." });
  }
  if (report.profileSelection.profile !== report.profile || report.profileSelection.ambiguous) {
    context.addIssue({ code: "custom", path: ["profileSelection"], message: "Persisted profile selection must identify the scored profile." });
  }
  if (report.featureSnapshotHash !== report.featureSnapshot.snapshotHash
    || canonicalJson(report.featureSnapshot.target) !== canonicalJson(report.target)
    || canonicalJson(report.featureSnapshot.task.profileSelection) !== canonicalJson(report.profileSelection)
    || report.featureSnapshot.validation.status !== report.validation.status
    || report.featureSnapshot.validation.boundTargetHash !== report.validation.boundTargetHash
    || canonicalJson(report.featureSnapshot.validation.resultEvidenceIds) !== canonicalJson(report.validation.resultEvidenceIds)
    || report.featureSnapshot.validation.negativeTests !== report.validation.negativeTests
    || report.featureSnapshot.action.requested !== report.requestedAction
    || report.featureSnapshot.action.explicitlyAuthorized !== report.explicitlyAuthorized
    || report.featureSnapshot.lineage.lineageId !== report.lineage.lineageId
    || report.featureSnapshot.integrity === "unvalidated") {
    context.addIssue({ code: "custom", path: ["featureSnapshot"], message: "Report fields must match a complete validated trusted feature snapshot." });
  }
  if (report.lineage.sourceSnapshotHash !== report.envelopeHash) {
    context.addIssue({ code: "custom", path: ["lineage", "sourceSnapshotHash"], message: "Report lineage must identify the sealed prepared envelope." });
  }
  const provenanceIdsForValidation = new Set(report.provenance.map((entry) => entry.evidenceId));
  const expectedCurrentValidation = report.validation.status === "passed"
    && report.validation.boundTargetHash === report.target.targetHash
    && report.validation.resultEvidenceIds.length > 0
    && report.validation.evidenceVisible
    && report.validation.resultEvidenceIds.every((id) => provenanceIdsForValidation.has(id));
  if (report.currentValidation !== expectedCurrentValidation) {
    context.addIssue({ code: "custom", path: ["currentValidation"], message: "Current validation must be a nonempty attestation bound to this target and supplied provenance." });
  }
  if (report.rubric.profile !== report.profile || report.rubric.version !== report.rubricVersion
    || report.rubricHash !== hashScoringSpec(report.rubric)) {
    context.addIssue({ code: "custom", path: ["rubricHash"], message: "Rubric hash must bind the full provider, requirements, items, levels, and applicability." });
  }
  if (report.representationHash !== hashScoringSpec(report.representation)) {
    context.addIssue({ code: "custom", path: ["representationHash"], message: "Representation hash must bind payload, visibility, retrieval, mappings, restorations, and warnings." });
  }
  if (report.scoringSpecVersion !== SCORING_SPEC_VERSION || report.scoringSpecHash !== hashScoringSpec(SCORING_SPEC_DEFINITION)) {
    context.addIssue({ code: "custom", path: ["scoringSpecHash"], message: "Scoring specification version and hash must match v2." });
  }
  const assessedWeightBps = report.criteria.reduce((sum, criterion) =>
    sum + (criterion.state === "unknown" || criterion.state === "not-applicable"
      ? 0
      : weights.get(criterion.criterion) ?? 0), 0);
  const weighted = (bound: "lowerPermille" | "upperPermille", selected = report.criteria, denominator = 10_000): number =>
    denominator === 0 ? 0 : roundHalfUp(selected.reduce((sum, criterion) =>
      sum + (weights.get(criterion.criterion) ?? 0) * criterion[bound], 0), denominator);
  const expectedUncappedLower = weighted("lowerPermille");
  const expectedUncappedUpper = weighted("upperPermille");
  if (report.uncappedComposite.lowerPermille !== expectedUncappedLower
    || report.uncappedComposite.upperPermille !== expectedUncappedUpper
    || report.uncappedComposite.percent !== roundHalfUp(expectedUncappedLower, 10)
    || report.uncappedComposite.assessedWeightBps !== assessedWeightBps) {
    context.addIssue({ code: "custom", path: ["uncappedComposite"], message: "Uncapped composite must be recomputed from criterion values and profile weights." });
  }
  const expectedGroups = REPORT_GROUPS.map((group) => {
    const selected = report.criteria.filter((criterion) => group.criteria.includes(criterion.criterion));
    const weightBps = group.criteria.reduce((sum, criterion) => sum + (weights.get(criterion) ?? 0), 0);
    return {
      id: group.id,
      criteria: group.criteria,
      weightBps,
      assessedWeightBps: selected.reduce((sum, criterion) =>
        sum + (criterion.state === "unknown" || criterion.state === "not-applicable"
          ? 0
          : weights.get(criterion.criterion) ?? 0), 0),
      lowerPermille: weighted("lowerPermille", selected, weightBps),
      upperPermille: weighted("upperPermille", selected, weightBps),
    };
  });
  if (canonicalJson(report.groups) !== canonicalJson(expectedGroups)) {
    context.addIssue({ code: "custom", path: ["groups"], message: "Grouped subscores must be derived from their declared criteria and weights." });
  }
  const expectedGates = hardGateFindingsForSignals(report.hardGateSignals);
  if (canonicalJson(report.hardGates) !== canonicalJson(expectedGates)) {
    context.addIssue({ code: "custom", path: ["hardGates"], message: "Hard-gate findings must be derived from the recorded gate signals." });
  }
  const expectedCapValues = scoreCapsForSignals(report);
  if (canonicalJson(report.caps) !== canonicalJson(expectedCapValues)) {
    context.addIssue({ code: "custom", path: ["caps"], message: "Caps must be derived from the recorded cap and gate signals." });
  }
  const maximumPermille = (expectedCapValues[0]?.maxPercent ?? 100) * 10;
  const expectedLower = Math.min(expectedUncappedLower, maximumPermille);
  const expectedUpper = Math.min(expectedUncappedUpper, maximumPermille);
  if (report.composite.lowerPermille !== expectedLower
    || report.composite.upperPermille !== expectedUpper
    || report.composite.assessedWeightBps !== assessedWeightBps) {
    context.addIssue({ code: "custom", path: ["composite"], message: "Composite bounds and assessed weight must apply the declared caps to the uncapped score." });
  }
  const provenanceIds = report.provenance.map((entry) => entry.evidenceId);
  if (new Set(provenanceIds).size !== provenanceIds.length) {
    context.addIssue({ code: "custom", path: ["provenance"], message: "Evidence provenance entries must be unique." });
  }
  const cited = new Set([
    ...report.criteria.flatMap((criterion) => criterion.evidenceIds),
    ...report.hardGates.flatMap((gate) => gate.evidenceIds),
  ]);
  const supplied = new Set(provenanceIds);
  for (const evidenceId of cited) {
    if (!supplied.has(evidenceId)) {
      context.addIssue({ code: "custom", path: ["provenance"], message: `Missing provenance for ${evidenceId}.` });
    }
  }
  if (report.composite.lowerPermille > report.composite.upperPermille
    || report.uncappedComposite.lowerPermille > report.uncappedComposite.upperPermille) {
    context.addIssue({ code: "custom", path: ["composite"], message: "Composite upper bound cannot be below its lower bound." });
  }
  if (report.composite.percent !== Math.floor((report.composite.lowerPermille + 5) / 10)) {
    context.addIssue({ code: "custom", path: ["composite", "percent"], message: "Percent must use round-half-up from the conservative lower permille bound." });
  }
  if (report.verdict !== expectedVerdict(report.composite.percent)) {
    context.addIssue({ code: "custom", path: ["verdict"], message: "Verdict must match the configured score thresholds." });
  }
  const blocked = report.hardGates.some((gate) => gate.effect === "block" || gate.effect === "quarantine");
  const quarantined = report.hardGates.some((gate) => gate.effect === "quarantine");
  if (quarantined && (report.effectivePercent !== null || report.effectiveVerdict !== "quarantined")) {
    context.addIssue({ code: "custom", path: ["effectiveVerdict"], message: "Quarantined evidence has no effective score." });
  } else if (!quarantined && blocked && (report.effectivePercent !== null || report.effectiveVerdict !== "blocked")) {
    context.addIssue({ code: "custom", path: ["effectiveVerdict"], message: "Blocked evidence has no effective score." });
  } else if (!blocked && (report.effectivePercent !== report.composite.percent || report.effectiveVerdict !== report.verdict)) {
    context.addIssue({ code: "custom", path: ["effectiveVerdict"], message: "Ungated effective score must match the capped composite." });
  }
  if (report.autonomousDurableAction && (blocked
    || report.requestedAction !== "durable-write"
    || report.composite.percent < 80
    || !report.currentValidation
    || !report.explicitlyAuthorized)) {
    context.addIssue({ code: "custom", path: ["autonomousDurableAction"], message: "Autonomous durable action prerequisites are not met." });
  }
  const provenance = report.criteria.find((criterion) => criterion.criterion === "P");
  const trust = report.criteria.find((criterion) => criterion.criterion === "T");
  const expectedAutonomous = report.requestedAction === "durable-write"
    && report.composite.percent >= 80
    && !blocked
    && (provenance?.lowerPermille ?? 0) >= 750
    && (trust?.lowerPermille ?? 0) >= 750
    && report.currentValidation
    && report.explicitlyAuthorized;
  if (report.autonomousDurableAction !== expectedAutonomous) {
    context.addIssue({ code: "custom", path: ["autonomousDurableAction"], message: "Autonomous durable action must be derived from score, gates, provenance, trust, validation, and authorization." });
  }
});
export type SufficiencyV2Report = z.infer<typeof SufficiencyV2ReportSchema>;

export const PreparedSufficiencyV2ResultSchema = z.union([
  z.strictObject({
    status: z.literal("scored"),
    mode: z.literal("shadow"),
    enforcementAuthority: z.literal("v1"),
    report: SufficiencyV2ReportSchema,
  }),
  z.strictObject({
    status: z.literal("unavailable"),
    mode: z.literal("shadow"),
    enforcementAuthority: z.literal("v1"),
    reason: z.enum(["explicit-profile-required", "validated-reduction-required", "failed-integrity", "target-identity-required"]),
    profileSelection: ProfileSelectionV2Schema,
    targetHash: HashSchema,
    featureSnapshotHash: HashSchema,
    representationHash: HashSchema,
  }),
  z.strictObject({
    status: z.literal("unavailable"),
    mode: z.literal("shadow"),
    enforcementAuthority: z.literal("v1"),
    reason: z.literal("legacy-artifact"),
  }),
]);
export type PreparedSufficiencyV2Result = z.infer<typeof PreparedSufficiencyV2ResultSchema>;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function hashScoringSpec(value: unknown): string {
  return hashText(canonicalJson(value));
}

export class ScoringV2Error extends Error {
  override readonly name = "ScoringV2Error";
}
