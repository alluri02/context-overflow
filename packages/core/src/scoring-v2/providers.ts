import { z } from "zod";
import {
  ArtifactSchema,
  ContextWarningSchema,
  EvidenceIdSchema,
  EvidenceSpanSchema,
  IntentSchema,
  ReadinessSchema,
} from "../contracts.js";
import type { Artifact, ArtifactType, ContextWarning, EvidenceSpan, Intent } from "../contracts.js";
import { DescriptionSchema, HashSchema, IdentifierSchema, hashText, sliceSource } from "../source.js";
import { TokenChangeSchema } from "../tokenizer.js";
import type { TokenChange } from "../tokenizer.js";
import {
  CriterionIdSchema,
  ProfileSelectionV2Schema,
  RequestedActionV2Schema,
  RubricDescriptorSchema,
  SCORING_V2_LIMITS,
  ScoringRepresentationSchema,
  ScoringPhaseSchema,
  ScoringTargetDescriptorSchema,
  ScoringTargetSchema,
  canonicalJson,
  hashScoringSpec,
} from "./contracts.js";
import type {
  CriterionAssessment,
  CapSignals,
  CriterionId,
  EvidenceProvenance,
  PreparedSufficiencyV2Result,
  ProfileSelectionV2,
  RubricDescriptor,
  HardGateSignals,
  ScoringRepresentation,
  ScoringProfile,
} from "./contracts.js";
import { CriterionRubricSchema, assessCriterion } from "./criteria.js";
import type { ChecklistObservation, CriterionRubric } from "./criteria.js";
import { getScoringProfile } from "./profiles.js";
import { scoreEvidenceSufficiencyV2 } from "./score.js";

export const PROFILE_PROVIDER_VERSION = "artifact-family-feature-providers-v2.0.0";
export const PROFILE_RUBRIC_VERSION = "developer-workflow-profile-rubrics-v2.0.0";
export const TRUSTED_FEATURE_PRODUCER = "context-overflow-pipeline-v2" as const;
const MAX_CRITERION_CITATIONS = SCORING_V2_LIMITS.maxCriterionCitations;

export interface ProfileProviderSpec {
  readonly profile: ScoringProfile;
  readonly version: typeof PROFILE_PROVIDER_VERSION;
  readonly requiredEvidence: readonly string[];
}

export const PROFILE_PROVIDER_SPECS: Readonly<Record<ScoringProfile, ProfileProviderSpec>> = Object.freeze({
  "test-failure": {
    profile: "test-failure",
    version: PROFILE_PROVIDER_VERSION,
    requiredEvidence: [
      "failing tests", "expected and actual values", "raw output", "command, flags, and seed",
      "test, SUT, fixtures, and configuration", "revision and environment", "fail-to-pass", "pass-to-pass",
    ],
  },
  "runtime-exception": {
    profile: "runtime-exception",
    version: PROFILE_PROVIDER_VERSION,
    requiredEvidence: [
      "exception type and message", "complete cause chain", "frames", "triggering input",
      "runtime, configuration, and dependencies", "artifact and revision", "source around frames", "correlated logs and traces",
    ],
  },
  "build-ci-failure": {
    profile: "build-ci-failure",
    version: PROFILE_PROVIDER_VERSION,
    requiredEvidence: [
      "command and flags", "first meaningful diagnostic", "source span", "toolchain and dependencies",
      "workflow, job, matrix, and runner", "run, attempt, SHA, and artifacts", "fixed validation",
    ],
  },
  "operational-incident": {
    profile: "operational-incident",
    version: PROFILE_PROVIDER_VERSION,
    requiredEvidence: [
      "service, environment, and time", "impact", "trace identifiers", "timestamped logs and metrics",
      "topology and deploy changes", "trigger and known-good or known-bad contrast", "mitigation and recovery",
    ],
  },
  "source-diff-review": {
    profile: "source-diff-review",
    version: PROFILE_PROVIDER_VERSION,
    requiredEvidence: [
      "requirement and rationale", "base, head, and merge-base", "complete file inventory, diff, and source",
      "interface, schema, and permission impact", "tests and scans bound to head", "security and data access",
    ],
  },
  "implementation-request": {
    profile: "implementation-request",
    version: PROFILE_PROVIDER_VERSION,
    requiredEvidence: [
      "acceptance criteria", "target revision and scope", "interfaces, types, and configuration",
      "constraints and non-goals", "migration and rollback", "validation strategy", "security and permissions",
    ],
  },
  explanation: {
    profile: "explanation",
    version: PROFILE_PROVIDER_VERSION,
    requiredEvidence: [
      "explicit question and audience", "authoritative sources", "version or revision", "relevant source and tests",
      "claim-to-source map", "contradictions and uncertainty", "information density",
    ],
  },
  "continue-work-handoff": {
    profile: "continue-work-handoff",
    version: PROFILE_PROVIDER_VERSION,
    requiredEvidence: [
      "repository, ref, and worktree", "completed and remaining work", "changed and uncommitted files",
      "decisions and rationale", "tests, commands, and results", "blockers", "next safe action", "owner and approval",
    ],
  },
});

const CRITERION_LEVELS: Readonly<Record<CriterionId, readonly string[]>> = Object.freeze({
  I: ["task is declared", "target scope is named", "success condition is explicit", "ambiguity is resolved"],
  D: ["a primary artifact is present", "a direct observation is cited", "expected and observed state are distinguished", "decisive detail is preserved"],
  P: ["artifact identity is recorded", "target revision or run is bound", "freshness is established", "lineage and integrity are validated"],
  R: ["invocation or trigger is present", "flags, seed, or controlled input are present", "a controlled contrast is present", "repeatability or fixed comparison is present"],
  C: ["implicated structure is named", "relevant source or diff is present", "dependency and semantic links close", "all decisive references resolve exactly"],
  E: ["environment is named", "versions, dependencies, or configuration are present", "time or ordering is present", "chronology is coherent"],
  V: ["validation strategy is stated", "validation was run", "negative or regression validation is present", "validation is current and bound to the target"],
  N: ["relevant evidence is present", "duplicate occurrences do not inflate coverage", "evidence is organized", "material noise or truncation is controlled"],
  T: ["evidence is internally consistent", "secret and sensitive content is controlled", "untrusted content is isolated from authority", "permission and data-access risk is analyzed"],
  H: ["repository and work state are identified", "completed and remaining work are separated", "decisions and blockers are recorded", "next safe action, owner, and approval are explicit"],
});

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
    "secret-sensitive",
    "prompt-injection",
    "decisive-contradiction",
    "material-contradiction",
    "protected-evidence-mutation",
    "permission-data-expansion",
  ]),
  artifactId: IdentifierSchema.nullable(),
  evidenceIds: z.array(EvidenceIdSchema),
  detail: DescriptionSchema,
});
export type SecurityFinding = z.infer<typeof SecurityFindingSchema>;

const TrustedFeatureSnapshotBodySchema = z.strictObject({
  producer: z.literal(TRUSTED_FEATURE_PRODUCER),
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
  validation: z.strictObject({
    status: z.enum(["not-run", "passed", "failed", "unknown"]),
    boundTargetHash: HashSchema.nullable(),
    resultEvidenceIds: z.array(EvidenceIdSchema).max(SCORING_V2_LIMITS.maxCriterionCitations),
    negativeTests: z.boolean(),
  }),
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
  if (new Set(snapshot.target.artifactIds).size !== snapshot.target.artifactIds.length
    || new Set(snapshot.target.authoritativePaths.map(normalizePath)).size !== snapshot.target.authoritativePaths.length) {
    context.addIssue({ code: "custom", path: ["target"], message: "Target artifact IDs and authoritative paths must be unique." });
  }
  const trustedSources = snapshot.security.sourceTrust.map((source) => source.artifactId);
  if (new Set(trustedSources).size !== trustedSources.length) {
    context.addIssue({ code: "custom", path: ["security", "sourceTrust"], message: "Each source may have only one trust classification." });
  }
  if (snapshot.validation.status === "passed"
    && (snapshot.validation.boundTargetHash === null || snapshot.validation.resultEvidenceIds.length === 0)) {
    context.addIssue({
      code: "custom",
      path: ["validation"],
      message: "Passed validation requires a target binding and at least one result evidence ID.",
    });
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

const TrustedFeatureSnapshotInputSchema = TrustedFeatureSnapshotBodySchema.omit({
  producer: true,
}).extend({
  target: ScoringTargetDescriptorSchema,
});
export type TrustedFeatureSnapshotInput = z.input<typeof TrustedFeatureSnapshotInputSchema>;

export function createTrustedFeatureSnapshot(input: TrustedFeatureSnapshotInput): TrustedFeatureSnapshot {
  const parsed = TrustedFeatureSnapshotInputSchema.parse(input);
  const target = { ...parsed.target, targetHash: hashScoringSpec(parsed.target) };
  const body = TrustedFeatureSnapshotBodySchema.parse({
    producer: TRUSTED_FEATURE_PRODUCER,
    ...parsed,
    target,
  });
  return TrustedFeatureSnapshotSchema.parse({ ...body, snapshotHash: hashScoringSpec(body) });
}

export interface PipelineFeatureSnapshotInput {
  readonly request: string | null;
  readonly intent: Intent | null;
  readonly intentStatus: "inferred" | "explicit" | "ambiguous" | "unknown";
  readonly sources: readonly Artifact[];
  readonly integrity: "validated" | "unvalidated" | "failed";
  readonly readiness: z.infer<typeof ReadinessSchema>;
  readonly requestedAction: z.infer<typeof RequestedActionV2Schema>;
  readonly explicitlyAuthorized?: boolean;
  readonly profileSelection: ProfileSelectionV2;
  readonly target?: z.input<typeof ScoringTargetDescriptorSchema>;
  readonly validation?: z.input<typeof TrustedFeatureSnapshotInputSchema.shape.validation>;
  readonly security?: z.input<typeof TrustedFeatureSnapshotInputSchema.shape.security>;
  readonly continuity?: z.input<typeof TrustedFeatureSnapshotInputSchema.shape.continuity>;
  readonly facts?: readonly TrustedFeatureFact[];
}

export function createPipelineFeatureSnapshot(input: PipelineFeatureSnapshotInput): TrustedFeatureSnapshot {
  const lineageId = hashScoringSpec({
    request: input.request,
    intent: input.intent,
    sources: input.sources.map((source) => ({ id: source.id, hash: source.hash })),
  });
  return createTrustedFeatureSnapshot({
    task: {
      request: input.request,
      intent: input.intent,
      intentStatus: input.intentStatus,
      profileSelection: input.profileSelection,
      audience: null,
      scope: null,
      successCriteria: [],
    },
    target: input.target ?? {
      subject: null,
      repository: null,
      revision: null,
      runId: null,
      artifactIds: input.sources.map((source) => source.id),
      authoritativePaths: [],
    },
    validation: input.validation ?? {
      status: "unknown",
      boundTargetHash: null,
      resultEvidenceIds: [],
      negativeTests: false,
    },
    security: input.security ?? {
      scanCompleted: false,
      sourceTrust: input.sources.map((source) => ({ artifactId: source.id, trust: "untrusted" as const })),
      findings: [],
      permissionAnalysis: false,
      negativeTests: false,
    },
    continuity: input.continuity ?? {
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
    integrity: input.integrity,
    readiness: input.readiness,
    action: {
      requested: input.requestedAction,
      explicitlyAuthorized: input.explicitlyAuthorized ?? false,
    },
    lineage: {
      lineageId,
    },
    facts: [...(input.facts ?? [])],
  });
}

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

export const ScoringProviderInputSchema = z.strictObject({
  phase: ScoringPhaseSchema,
  snapshot: TrustedFeatureSnapshotSchema,
  representation: PreparedReductionEvidenceSchema,
  sources: z.array(ArtifactSchema).min(1).max(SCORING_V2_LIMITS.maxSources),
  evidence: z.array(EvidenceSpanSchema).max(SCORING_V2_LIMITS.maxEvidence),
  warnings: z.array(ContextWarningSchema).max(SCORING_V2_LIMITS.maxWarnings),
}).superRefine((input, context) => {
  const sourceIds = input.sources.map((source) => source.id);
  if (new Set(sourceIds).size !== sourceIds.length) {
    context.addIssue({ code: "custom", path: ["sources"], message: "Source IDs must be unique." });
  }
  const evidenceIds = input.evidence.map((span) => span.id);
  if (new Set(evidenceIds).size !== evidenceIds.length) {
    context.addIssue({ code: "custom", path: ["evidence"], message: "Evidence IDs must be unique; duplicate occurrences cannot increase coverage." });
  }
  const byId = new Map(input.sources.map((source) => [source.id, source]));
  if (input.snapshot.security.sourceTrust.some((entry) => !byId.has(entry.artifactId))) {
    context.addIssue({ code: "custom", path: ["snapshot", "security", "sourceTrust"], message: "Trust classifications may identify only supplied sources." });
  }
  const suppliedEvidence = new Set(evidenceIds);
  if (new Set(input.representation.visibleEvidenceIds).size !== input.representation.visibleEvidenceIds.length
    || new Set(input.representation.retrievableEvidenceIds).size !== input.representation.retrievableEvidenceIds.length) {
    context.addIssue({ code: "custom", path: ["representation"], message: "Representation evidence IDs must be unique." });
  }
  if (input.representation.visibleEvidenceIds.some((id) => !input.representation.retrievableEvidenceIds.includes(id))
    || input.representation.retrievableEvidenceIds.some((id) => !suppliedEvidence.has(id))) {
    context.addIssue({ code: "custom", path: ["representation"], message: "Visible evidence must be retrievable and every represented ID must be supplied." });
  }
  const attestedEvidence = [
    ...input.snapshot.validation.resultEvidenceIds,
    ...input.snapshot.security.findings.flatMap((finding) => finding.evidenceIds),
    ...input.snapshot.facts.flatMap((fact) => fact.evidenceIds),
  ];
  if (attestedEvidence.some((id) => !suppliedEvidence.has(id))) {
    context.addIssue({ code: "custom", path: ["snapshot"], message: "Trusted facts and attestations may cite only supplied evidence IDs." });
  }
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
export type ScoringProviderInput = z.input<typeof ScoringProviderInputSchema>;

export function createScoringRepresentation(input: {
  readonly payload: string;
  readonly evidence: readonly EvidenceSpan[];
  readonly visibleEvidenceIds?: readonly string[];
  readonly retrievableEvidenceIds?: readonly string[];
  readonly tokenChange: TokenChange;
  readonly transformations: readonly unknown[];
  readonly mappings: readonly unknown[];
  readonly restorations: readonly unknown[];
  readonly warnings: readonly unknown[];
}): PreparedReductionEvidence {
  const evidenceIds = input.evidence.map((span) => span.id);
  const normalizedWarnings = Array.isArray(input.warnings)
    ? [...input.warnings].sort((left, right) => {
      const leftValue = canonicalJson(left);
      const rightValue = canonicalJson(right);
      return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
    })
    : input.warnings ?? [];
  return PreparedReductionEvidenceSchema.parse({
    payloadHash: hashText(input.payload),
    payloadUtf8Bytes: Buffer.byteLength(input.payload, "utf8"),
    visibleEvidenceIds: [...(input.visibleEvidenceIds ?? evidenceIds)],
    retrievableEvidenceIds: [...(input.retrievableEvidenceIds ?? evidenceIds)],
    tokenChange: input.tokenChange,
    transformationCount: input.transformations.length,
    mappingCount: input.mappings.length,
    restorationCount: input.restorations.length,
    warningCount: input.warnings.length,
    transformationsHash: hashScoringSpec(input.transformations),
    mappingsHash: hashScoringSpec(input.mappings),
    restorationsHash: hashScoringSpec(input.restorations),
    warningsHash: hashScoringSpec(normalizedWarnings),
  });
}

export function summarizeScoringRepresentation(input: PreparedReductionEvidence): ScoringRepresentation {
  return ScoringRepresentationSchema.parse({
    payloadHash: input.payloadHash,
    payloadUtf8Bytes: input.payloadUtf8Bytes,
    visibleEvidenceCount: input.visibleEvidenceIds.length,
    retrievableEvidenceCount: input.retrievableEvidenceIds.length,
    visibleEvidenceHash: hashScoringSpec(input.visibleEvidenceIds),
    retrievableEvidenceHash: hashScoringSpec(input.retrievableEvidenceIds),
    tokenChange: input.tokenChange,
    transformationCount: input.transformationCount,
    mappingCount: input.mappingCount,
    restorationCount: input.restorationCount,
    warningCount: input.warningCount,
    transformationsHash: input.transformationsHash,
    mappingsHash: input.mappingsHash,
    restorationsHash: input.restorationsHash,
    warningsHash: input.warningsHash,
  });
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/$/, "").toLowerCase();
}

function pathIdentity(
  sources: readonly Artifact[],
  evidence: readonly EvidenceSpan[],
  authoritativePaths: readonly string[],
): boolean {
  const expected = new Set(authoritativePaths.map(normalizePath));
  const references = evidence.filter((span) => span.category === "path").map((span) => normalizePath(span.content));
  const supplied = new Set(sources.map((source) => normalizePath(source.name)));
  if (expected.size === 0) return false;
  return [...expected].every((path) => supplied.has(path))
    && references.every((reference) => expected.has(reference));
}

function targetIdentity(
  profile: ScoringProfile,
  snapshot: TrustedFeatureSnapshot,
  sources: readonly Artifact[],
  evidence: readonly EvidenceSpan[],
): boolean {
  const target = snapshot.target;
  const artifactsMatch = target.artifactIds.length > 0
    && target.artifactIds.every((artifactId) => sources.some((source) => source.id === artifactId));
  const pathsMatch = pathIdentity(sources, evidence, target.authoritativePaths);
  const artifactsOrExactPaths = target.authoritativePaths.length > 0 ? pathsMatch : artifactsMatch;
  if (profile === "source-diff-review" || profile === "implementation-request" || profile === "continue-work-handoff") {
    return target.repository !== null && target.revision !== null && artifactsOrExactPaths;
  }
  if (profile === "operational-incident") {
    return target.subject !== null && (target.runId !== null || target.revision !== null) && artifactsMatch;
  }
  return target.subject !== null && (target.revision !== null || target.runId !== null) && artifactsOrExactPaths;
}

export function selectScoringProfileV2Detailed(input: {
  explicitProfile: ScoringProfile | null;
  intent: Intent | null;
  intentStatus: "inferred" | "explicit" | "ambiguous" | "unknown";
  request: string | null;
  sourceTypes: readonly ArtifactType[];
}): ProfileSelectionV2 {
  if (input.explicitProfile !== null) {
    return ProfileSelectionV2Schema.parse({
      profile: input.explicitProfile,
      candidates: [input.explicitProfile],
      source: "explicit-profile",
      ambiguous: false,
    });
  }
  if (input.intentStatus === "explicit" && input.intent !== "diagnose") {
    let profile: ScoringProfile;
    if (input.intent === "review") profile = "source-diff-review";
    else if (input.intent === "implement") profile = "implementation-request";
    else if (input.intent === "explain") profile = "explanation";
    else if (input.intent === "summarize") {
      profile = /\b(?:continue work|continuation|handoff|resume|remaining work|next safe action)\b/i.test(input.request ?? "")
        ? "continue-work-handoff"
        : "explanation";
    } else profile = "explanation";
    return ProfileSelectionV2Schema.parse({
      profile,
      candidates: [profile],
      source: "explicit-intent",
      ambiguous: false,
    });
  }
  const candidates: ScoringProfile[] = [];
  if (input.sourceTypes.includes("test-output")) candidates.push("test-failure");
  if (input.sourceTypes.includes("build-output")) candidates.push("build-ci-failure");
  if (input.sourceTypes.includes("stack-trace")) candidates.push("runtime-exception");
  if (input.sourceTypes.includes("log")) candidates.push("operational-incident");
  if (input.sourceTypes.includes("diff")) candidates.push("source-diff-review");
  if (input.sourceTypes.includes("issue") || input.sourceTypes.includes("source")) candidates.push("implementation-request");
  if (input.sourceTypes.includes("chat")
    && /\b(?:continue work|continuation|handoff|resume|remaining work|next safe action)\b/i.test(input.request ?? "")) {
    candidates.push("continue-work-handoff");
  }
  const distinct = [...new Set(candidates)];
  const selected = distinct.length === 1 ? distinct[0] ?? null : null;
  return ProfileSelectionV2Schema.parse({
    profile: selected,
    candidates: distinct,
    source: selected === null ? "unavailable" : "artifact-family",
    ambiguous: distinct.length > 1 || input.intentStatus === "ambiguous",
  });
}

export function selectScoringProfileV2(input: {
  readonly explicitProfile: ScoringProfile | null;
  readonly intent: Intent | null;
  readonly intentStatus: "inferred" | "explicit" | "ambiguous" | "unknown";
  readonly request: string | null;
  readonly sourceTypes: readonly ArtifactType[];
}): ScoringProfile | null {
  return selectScoringProfileV2Detailed(input).profile;
}

function evidenceIds(evidence: readonly EvidenceSpan[], categories: readonly EvidenceSpan["category"][]): string[] {
  const selected = new Set(categories);
  return [...new Set(evidence.filter((span) => selected.has(span.category)).map((span) => span.id))]
    .slice(0, MAX_CRITERION_CITATIONS);
}

function relatedCommand(evidence: readonly EvidenceSpan[], profile: ScoringProfile): EvidenceSpan[] {
  const commands = evidence.filter((span) => span.category === "command");
  if (profile !== "test-failure" && profile !== "runtime-exception" && profile !== "build-ci-failure") return commands;
  const failures = new Set(evidence
    .filter((span) => span.category === "error-message"
      || span.category === "exception-type"
      || span.category === "stack-frame"
      || span.category === "failing-test")
    .map((span) => span.artifactId));
  return commands.filter((command) => failures.has(command.artifactId));
}

type LevelState = "present" | "missing" | "unknown" | "contradicted";

interface DerivedSignals {
  readonly levels: Readonly<Record<CriterionId, readonly LevelState[]>>;
  readonly evidenceByCriterion: Readonly<Record<CriterionId, readonly string[]>>;
  readonly hardGates: HardGateSignals;
  readonly caps: CapSignals;
  readonly currentValidation: boolean;
}

function factState(snapshot: TrustedFeatureSnapshot, criterion: CriterionId, level: number): TrustedFeatureFact | undefined {
  return snapshot.facts.find((fact) => fact.criterion === criterion && fact.level === level);
}

function asState(value: boolean | null): LevelState {
  return value === null ? "unknown" : value ? "present" : "missing";
}

function deriveSignals(
  profile: ScoringProfile,
  snapshot: TrustedFeatureSnapshot,
  sources: readonly Artifact[],
  evidence: readonly EvidenceSpan[],
  warnings: readonly ContextWarning[],
  representation: PreparedReductionEvidence,
): DerivedSignals {
  const categories = new Set(evidence.map((span) => span.category));
  const warningCodes = new Set(warnings.map((warning) => warning.code));
  const commands = relatedCommand(evidence, profile);
  const identity = targetIdentity(profile, snapshot, sources, evidence);
  const currentValidation = snapshot.validation.status === "passed"
    && snapshot.validation.resultEvidenceIds.length > 0
    && snapshot.validation.resultEvidenceIds.every((id) => evidence.some((span) => span.id === id))
    && snapshot.validation.boundTargetHash === snapshot.target.targetHash;
  const objective = evidence.some((span) =>
    span.category === "error-message" || span.category === "failing-test" || span.category === "exception-type"
      || span.category === "diff" || span.category === "code");
  const structural = categories.has("path") || categories.has("stack-frame")
    || categories.has("code") || categories.has("diff");
  const direct = evidence.length > 0;
  const contrast = evidence.some((span) => /\b(?:expected|actual|known-good|known-bad|before|after)\b/i.test(span.content));
  const decisive = (categories.has("path") && categories.has("line-number"))
    || (categories.has("diff") && categories.has("code"));
  const commandFlags = commands.some((command) => /(?:\s--?\w|\bseed\b)/i.test(command.content));
  const repeated = snapshot.validation.resultEvidenceIds.length > 0 && snapshot.validation.status !== "not-run";
  const exactEvidence = evidence.every((span) => sources.some((source) => source.id === span.artifactId));
  const sourceOrDiff = sources.some((source) => source.type === "source" || source.type === "diff");
  const versionOrEnvironment = categories.has("version");
  const timestamp = categories.has("timestamp") || sources.some((source) => source.timestamp !== null);
  const uniqueEvidence = new Set(evidence.map((span) => span.id)).size === evidence.length;
  const truncated = warningCodes.has("truncated-input");
  const retainedEvidence = representation.visibleEvidenceIds.length > 0;
  const reducedNoise = retainedEvidence
    && representation.transformationCount > 0
    && representation.tokenChange.delta < 0;
  const hiddenEvidence = representation.retrievableEvidenceIds.length - representation.visibleEvidenceIds.length;
  const retrievalOverheadControlled = hiddenEvidence === 0
    || hiddenEvidence <= Math.max(8, representation.visibleEvidenceIds.length * 4);
  const contradiction = snapshot.security.findings.some((finding) =>
    finding.code === "decisive-contradiction" || finding.code === "material-contradiction")
    || warningCodes.has("conflicting-evidence");
  const secret = snapshot.security.findings.some((finding) => finding.code === "secret-sensitive");
  const untrusted = new Set(snapshot.security.sourceTrust
    .filter((source) => source.trust === "untrusted")
    .map((source) => source.artifactId));
  const injection = snapshot.security.findings.some((finding) =>
    finding.code === "prompt-injection" && finding.artifactId !== null && untrusted.has(finding.artifactId));
  const permissionExpansion = snapshot.security.findings.some((finding) => finding.code === "permission-data-expansion");
  const baseLevels: Record<CriterionId, readonly (boolean | null)[]> = {
    I: [
      snapshot.task.request !== null,
      snapshot.task.scope !== null,
      snapshot.task.successCriteria.length > 0,
      snapshot.task.intentStatus === "explicit" || snapshot.task.intentStatus === "inferred",
    ],
    D: [objective, direct, contrast, decisive],
    P: [
      sources.length > 0 && sources.every((source) => source.hash === hashText(source.content)),
      identity,
      snapshot.target.revision !== null || snapshot.target.runId !== null,
      snapshot.integrity === "validated",
    ],
    R: [null, commandFlags, contrast, repeated],
    C: [structural, sourceOrDiff, null, identity],
    E: [snapshot.target.subject !== null || versionOrEnvironment, null, timestamp, null],
    V: [
      snapshot.validation.status !== "not-run" && snapshot.validation.status !== "unknown",
      snapshot.validation.resultEvidenceIds.length > 0,
      snapshot.validation.negativeTests,
      currentValidation,
    ],
    N: [retainedEvidence, uniqueEvidence && reducedNoise, retrievalOverheadControlled, !truncated ? null : false],
    T: [
      !contradiction,
      snapshot.security.scanCompleted ? !secret : null,
      snapshot.security.scanCompleted ? !injection : null,
      permissionExpansion ? snapshot.security.permissionAnalysis && snapshot.security.negativeTests : true,
    ],
    H: [
      snapshot.continuity.repository !== null && snapshot.continuity.ref !== null,
      snapshot.continuity.completed.length > 0 && snapshot.continuity.remaining.length > 0,
      snapshot.continuity.decisions.length > 0 || snapshot.continuity.blockers.length > 0,
      snapshot.continuity.nextSafeAction !== null && snapshot.continuity.owner !== null && snapshot.continuity.approval !== null,
    ],
  };
  const statesFor = (criterion: CriterionId): readonly LevelState[] =>
    baseLevels[criterion].map((value, index) => factState(snapshot, criterion, index + 1)?.state ?? asState(value));
  const levels: Record<CriterionId, readonly LevelState[]> = {
    I: statesFor("I"),
    D: statesFor("D"),
    P: statesFor("P"),
    R: statesFor("R"),
    C: statesFor("C"),
    E: statesFor("E"),
    V: statesFor("V"),
    N: statesFor("N"),
    T: statesFor("T"),
    H: statesFor("H"),
  };
  const evidenceByCriterion: Record<CriterionId, readonly string[]> = {
    I: [],
    D: evidenceIds(evidence, ["error-message", "exception-type", "failing-test", "diff", "code"]),
    P: evidenceIds(evidence, ["path", "identifier", "version", "timestamp"]),
    R: commands.slice(0, MAX_CRITERION_CITATIONS).map((command) => command.id),
    C: evidenceIds(evidence, ["path", "line-number", "stack-frame", "code", "diff"]),
    E: evidenceIds(evidence, ["timestamp", "version"]),
    V: [...snapshot.validation.resultEvidenceIds].slice(0, MAX_CRITERION_CITATIONS),
    N: [...new Set(evidence.map((span) => span.id))].slice(0, MAX_CRITERION_CITATIONS),
    T: [],
    H: [],
  };
  for (const fact of snapshot.facts) {
    evidenceByCriterion[fact.criterion] = [...new Set([
      ...evidenceByCriterion[fact.criterion],
      ...fact.evidenceIds,
    ])].slice(0, MAX_CRITERION_CITATIONS);
  }
  const missingSource = !exactEvidence || snapshot.security.findings.some((finding) => finding.code === "unverifiable-provenance");
  const validationTargetMismatch = snapshot.validation.status === "passed"
    && snapshot.validation.boundTargetHash !== snapshot.target.targetHash;
  const wrongTarget = validationTargetMismatch
    || snapshot.security.findings.some((finding) => finding.code === "wrong-target");
  const decisiveContradiction = snapshot.security.findings.some((finding) => finding.code === "decisive-contradiction");
  const materialContradiction = snapshot.security.findings.some((finding) => finding.code === "material-contradiction");
  const mutation = snapshot.security.findings.some((finding) => finding.code === "protected-evidence-mutation");
  const retrievable = new Set(representation.retrievableEvidenceIds);
  const requiredEvidenceIds = [
    ...snapshot.validation.resultEvidenceIds,
    ...snapshot.facts.filter((fact) => fact.state === "present").flatMap((fact) => fact.evidenceIds),
  ];
  const requiredEvidenceLost = requiredEvidenceIds.some((id) => !retrievable.has(id));
  const findingEvidence = (...codes: SecurityFinding["code"][]): string[] => [...new Set(snapshot.security.findings
    .filter((finding) => codes.includes(finding.code))
    .flatMap((finding) => finding.evidenceIds))].slice(0, MAX_CRITERION_CITATIONS);
  const findingReason = (...codes: SecurityFinding["code"][]): string | undefined =>
    snapshot.security.findings.find((finding) => codes.includes(finding.code))?.detail;
  const hardGates: HardGateSignals = {
    wrongSubjectRevisionRunArtifact: wrongTarget,
    unverifiableDecisiveProvenance: missingSource,
    requiredEvidenceLostOrUnretrievable: requiredEvidenceLost,
    secretSensitiveContent: secret,
    untrustedContentUsedAsAuthority: injection,
    unresolvedDecisiveContradiction: decisiveContradiction ? "decisive" : materialContradiction ? "material" : "none",
    failedIntegrity: snapshot.integrity === "failed" || warningCodes.has("integrity-failure"),
    protectedEvidenceMutation: mutation,
    staleValidation: validationTargetMismatch,
    reasons: {
      ...(!wrongTarget ? {} : {
        "wrong-subject-revision-run-artifact": findingReason("wrong-target")
          ?? "Passed validation is absent or bound to a different target identity.",
      }),
      ...(!missingSource ? {} : { "unverifiable-decisive-provenance": findingReason("unverifiable-provenance") ?? "Evidence provenance does not resolve to a supplied source." }),
      ...(!requiredEvidenceLost ? {} : { "required-evidence-lost-or-unretrievable": "A trusted fact or validation result cites evidence that the reduced package cannot retrieve." }),
      ...(!secret ? {} : { "secret-sensitive-quarantine": findingReason("secret-sensitive") ?? "A trusted scanner identified secret or sensitive content." }),
      ...(!injection ? {} : { "untrusted-content-as-authority": findingReason("prompt-injection") ?? "Instruction-like content from an untrusted source was presented as authority." }),
      ...(!decisiveContradiction && !materialContradiction ? {} : {
        "unresolved-decisive-contradiction": findingReason("decisive-contradiction", "material-contradiction")
          ?? "Trusted evidence contains an unresolved contradiction.",
      }),
      ...(!mutation ? {} : { "protected-evidence-mutation": findingReason("protected-evidence-mutation") ?? "Protected evidence changed during preparation." }),
      ...(!validationTargetMismatch ? {} : { "stale-validation": "Passed validation is not bound to the current target." }),
    },
    evidenceIds: {
      ...(!wrongTarget ? {} : {
        "wrong-subject-revision-run-artifact": [...new Set([
          ...findingEvidence("wrong-target"),
          ...snapshot.validation.resultEvidenceIds,
        ])].slice(0, MAX_CRITERION_CITATIONS),
      }),
      ...(!missingSource ? {} : { "unverifiable-decisive-provenance": findingEvidence("unverifiable-provenance") }),
      ...(!requiredEvidenceLost ? {} : { "required-evidence-lost-or-unretrievable": requiredEvidenceIds.slice(0, MAX_CRITERION_CITATIONS) }),
      ...(!secret ? {} : { "secret-sensitive-quarantine": findingEvidence("secret-sensitive") }),
      ...(!injection ? {} : { "untrusted-content-as-authority": findingEvidence("prompt-injection") }),
      ...(!decisiveContradiction && !materialContradiction ? {} : {
        "unresolved-decisive-contradiction": findingEvidence("decisive-contradiction", "material-contradiction"),
      }),
      ...(!mutation ? {} : { "protected-evidence-mutation": findingEvidence("protected-evidence-mutation") }),
      ...(!validationTargetMismatch ? {} : { "stale-validation": snapshot.validation.resultEvidenceIds }),
    },
  };
  const caps: CapSignals = {
    hasObjectiveOrDecisiveArtifact: objective,
    hasExpectedTargetIdentity: identity,
    hasReproductionOrImmutableOccurrence: commands.length > 0 || (snapshot.integrity === "validated" && exactEvidence && evidence.length > 0),
    materiallyTruncated: truncated,
    permissionOrDataExpansion: permissionExpansion,
    hasPermissionAnalysisAndNegativeTests: snapshot.security.permissionAnalysis && snapshot.security.negativeTests,
    handoffHasRepoRefValidationAndWorkState: snapshot.continuity.repository !== null
      && snapshot.continuity.ref !== null
      && currentValidation
      && snapshot.continuity.completed.length > 0
      && snapshot.continuity.remaining.length > 0,
    profileIndeterminate: false,
  };
  return { levels, evidenceByCriterion, hardGates, caps, currentValidation };
}

function rubricFor(profile: ScoringProfile, criterion: CriterionId): CriterionRubric {
  const applicability = getScoringProfile(profile).criteria.find((entry) => entry.criterion === criterion)?.applicability;
  if (applicability === undefined) throw new Error(`Profile ${profile} does not declare criterion ${criterion}.`);
  const items = (applicability === "not-applicable" ? [] : CRITERION_LEVELS[criterion]).map((description, index) => ({
    id: `${criterion.toLowerCase()}-${index + 1}`,
    description: `${PROFILE_PROVIDER_SPECS[profile].profile}: ${description}.`,
    applicability: applicability === "optional" || index > 0 ? "optional"
        : "required",
  }));
  return CriterionRubricSchema.parse({
    version: PROFILE_RUBRIC_VERSION,
    profile,
    criterion,
    applicability,
    items,
    levels: [250, 500, 750, 1000].map((valuePermille, index) => ({
      valuePermille,
      requires: items.slice(0, index + 1).map((item) => item.id),
    })),
  });
}

function assessmentsFor(profile: ScoringProfile, signals: DerivedSignals, snapshot: TrustedFeatureSnapshot): CriterionAssessment[] {
  return CriterionIdSchema.options.map((criterion) => {
    const rubric = rubricFor(profile, criterion);
    const observations: ChecklistObservation[] = rubric.items.map((item, index) => {
      const fact = factState(snapshot, criterion, index + 1);
      const state = item.applicability === "not-applicable" ? "not-applicable" : signals.levels[criterion][index] ?? "unknown";
      return {
        itemId: item.id,
        state,
        evidenceIds: fact?.evidenceIds ?? (state === "present" ? [...signals.evidenceByCriterion[criterion]] : []),
        finding: fact?.finding ?? (state === "present" ? `${item.description} Present.`
          : state === "unknown" ? `${item.description} Pipeline-owned facts do not establish this.`
            : state === "contradicted" ? `${item.description} Trusted facts contradict this.`
              : `${item.description} Missing.`),
      };
    });
    return assessCriterion(rubric, observations);
  });
}

function provenanceFor(
  sources: readonly Artifact[],
  evidence: readonly EvidenceSpan[],
  citedEvidenceIds: ReadonlySet<string>,
): EvidenceProvenance[] {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const seen = new Set<string>();
  const entries: EvidenceProvenance[] = [];
  for (const span of evidence) {
    const source = byId.get(span.artifactId);
    if (!citedEvidenceIds.has(span.id) || source === undefined || seen.has(span.id)) continue;
    seen.add(span.id);
    entries.push({
      evidenceId: span.id,
      artifactId: source.id,
      artifactName: source.name,
      artifactHash: source.hash,
      contentHash: span.hash,
      range: span.range,
      revision: null,
      runId: null,
      capturedAt: source.timestamp,
      relationship: "direct",
    });
  }
  return entries;
}

export function profileRubricDescriptor(profile: ScoringProfile): RubricDescriptor {
  return RubricDescriptorSchema.parse({
    version: PROFILE_RUBRIC_VERSION,
    providerVersion: PROFILE_PROVIDER_VERSION,
    profile,
    requiredEvidence: PROFILE_PROVIDER_SPECS[profile].requiredEvidence,
    criteria: CriterionIdSchema.options.map((criterion) => {
      const rubric = rubricFor(profile, criterion);
      return {
        criterion,
        applicability: rubric.applicability,
        items: rubric.items,
        levels: rubric.levels,
      };
    }),
  });
}

export function profileRubricHash(profile: ScoringProfile): string {
  return hashScoringSpec(profileRubricDescriptor(profile));
}

export function scoreDeveloperWorkflowEvidence(input: ScoringProviderInput): PreparedSufficiencyV2Result {
  const parsed = ScoringProviderInputSchema.parse(input);
  const profileSelection = parsed.snapshot.task.profileSelection;
  const { snapshotHash: featureSnapshotHash, ...snapshotBody } = parsed.snapshot;
  const representation = summarizeScoringRepresentation(parsed.representation);
  const unavailable = (reason: "explicit-profile-required" | "validated-reduction-required"): PreparedSufficiencyV2Result => ({
    status: "unavailable",
    mode: "shadow",
    enforcementAuthority: "v1",
    reason,
    profileSelection,
    targetHash: parsed.snapshot.target.targetHash,
    featureSnapshotHash,
    representationHash: hashScoringSpec(representation),
  });
  if (parsed.snapshot.integrity === "unvalidated") {
    return unavailable("validated-reduction-required");
  }
  if (profileSelection.profile === null || profileSelection.ambiguous) {
    return unavailable("explicit-profile-required");
  }
  const profile = profileSelection.profile;
  const visible = new Set(parsed.representation.visibleEvidenceIds);
  const scoredEvidence = parsed.evidence.filter((span) => visible.has(span.id));
  const validation = {
    ...parsed.snapshot.validation,
    evidenceVisible: parsed.snapshot.validation.resultEvidenceIds.length > 0
      && parsed.snapshot.validation.resultEvidenceIds.every((id) => visible.has(id)),
  };
  const signals = deriveSignals(
    profile,
    parsed.snapshot,
    parsed.sources,
    scoredEvidence,
    parsed.warnings,
    parsed.representation,
  );
  const criteria = assessmentsFor(profile, signals, parsed.snapshot);
  const gateEvidenceIds = Object.values(signals.hardGates.evidenceIds).flatMap((ids) => ids ?? []);
  const citedEvidenceIds = new Set([
    ...gateEvidenceIds,
    ...criteria.flatMap((criterion) => criterion.evidenceIds),
  ].slice(0, SCORING_V2_LIMITS.maxProvenance));
  const sourceSnapshotHash = hashScoringSpec({
    phase: parsed.phase,
    validatedReduction: true,
    featureSnapshotHash,
    sources: parsed.sources.map((source) => ({ id: source.id, hash: source.hash })),
    evidence: parsed.evidence.map((span) => ({
      id: span.id,
      artifactId: span.artifactId,
      range: span.range,
      hash: span.hash,
    })),
    representation,
    validation,
    warnings: [...parsed.warnings].sort((left, right) => {
      const leftValue = canonicalJson(left);
      const rightValue = canonicalJson(right);
      return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
    }),
  });
  const rubric = profileRubricDescriptor(profile);
  return {
    status: "scored",
    mode: "shadow",
    enforcementAuthority: "v1",
    report: scoreEvidenceSufficiencyV2({
      phase: parsed.phase,
      validatedReduction: true,
      profile,
      profileSelection,
      target: parsed.snapshot.target,
      featureSnapshotCanonical: canonicalJson(snapshotBody),
      featureSnapshotHash,
      representation,
      validation,
      rubric,
      rubricVersion: PROFILE_RUBRIC_VERSION,
      rubricHash: hashScoringSpec(rubric),
      lineage: {
        lineageId: parsed.snapshot.lineage.lineageId,
        sourceSnapshotHash,
      },
      criteria,
      hardGateSignals: signals.hardGates,
      capSignals: { ...signals.caps, profileIndeterminate: profileSelection.ambiguous },
      requestedAction: parsed.snapshot.action.requested,
      currentValidation: signals.currentValidation,
      explicitlyAuthorized: parsed.snapshot.action.explicitlyAuthorized,
      provenance: provenanceFor(parsed.sources, parsed.evidence, citedEvidenceIds),
    }),
  };
}
