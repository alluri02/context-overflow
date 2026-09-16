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
import { DescriptionSchema, HashSchema, IdentifierSchema, hashText } from "../source.js";
import {
  CriterionIdSchema,
  RequestedActionV2Schema,
  ScoringPhaseSchema,
  ScoringProfileSchema,
  hashScoringSpec,
} from "./contracts.js";
import type {
  CriterionAssessment,
  CriterionId,
  EvidenceProvenance,
  ScoringProfile,
  SufficiencyV2Report,
} from "./contracts.js";
import { CriterionRubricSchema, assessCriterion } from "./criteria.js";
import type { ChecklistObservation, CriterionRubric } from "./criteria.js";
import type { CapSignals, HardGateSignals } from "./gates.js";
import { getScoringProfile } from "./profiles.js";
import { scoreEvidenceSufficiencyV2 } from "./score.js";

export const PROFILE_PROVIDER_VERSION = "artifact-family-feature-providers-v2.0.0";
export const PROFILE_RUBRIC_VERSION = "developer-workflow-profile-rubrics-v2.0.0";
export const TRUSTED_FEATURE_PRODUCER = "context-overflow-pipeline-v2" as const;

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
  evidenceIds: z.array(EvidenceIdSchema),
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

const TargetDescriptorSchema = z.strictObject({
  subject: DescriptionSchema.nullable(),
  repository: DescriptionSchema.nullable(),
  revision: DescriptionSchema.nullable(),
  runId: DescriptionSchema.nullable(),
  artifactIds: z.array(IdentifierSchema),
  authoritativePaths: z.array(DescriptionSchema),
});

const TrustedFeatureSnapshotBodySchema = z.strictObject({
  producer: z.literal(TRUSTED_FEATURE_PRODUCER),
  task: z.strictObject({
    request: DescriptionSchema.nullable(),
    intent: IntentSchema.nullable(),
    intentStatus: z.enum(["inferred", "explicit", "ambiguous", "unknown"]),
    explicitProfile: ScoringProfileSchema.nullable(),
    audience: DescriptionSchema.nullable(),
    scope: DescriptionSchema.nullable(),
    successCriteria: z.array(DescriptionSchema),
  }),
  target: TargetDescriptorSchema.extend({ targetHash: HashSchema }),
  validation: z.strictObject({
    status: z.enum(["not-run", "passed", "failed", "unknown"]),
    boundTargetHash: HashSchema.nullable(),
    resultEvidenceIds: z.array(EvidenceIdSchema),
    negativeTests: z.boolean(),
  }),
  security: z.strictObject({
    scanCompleted: z.boolean(),
    sourceTrust: z.array(z.strictObject({
      artifactId: IdentifierSchema,
      trust: z.enum(["trusted-primary", "trusted-derived", "untrusted"]),
    })),
    findings: z.array(SecurityFindingSchema),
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
    parentSnapshotHash: HashSchema.nullable(),
  }),
  facts: z.array(TrustedFeatureFactSchema),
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
});
export type TrustedFeatureSnapshot = z.infer<typeof TrustedFeatureSnapshotSchema>;

const TrustedFeatureSnapshotInputSchema = TrustedFeatureSnapshotBodySchema.omit({
  producer: true,
}).extend({
  target: TargetDescriptorSchema,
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

const ScoringProviderInputSchema = z.strictObject({
  phase: ScoringPhaseSchema,
  snapshot: TrustedFeatureSnapshotSchema,
  sources: z.array(ArtifactSchema),
  evidence: z.array(EvidenceSpanSchema),
  warnings: z.array(ContextWarningSchema),
});
export type ScoringProviderInput = z.input<typeof ScoringProviderInputSchema>;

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

function profileFor(input: {
  explicitProfile: ScoringProfile | null;
  intent: Intent | null;
  request: string | null;
  sourceTypes: readonly ArtifactType[];
}): ScoringProfile {
  if (input.explicitProfile !== null) return input.explicitProfile;
  if (input.intent === "review") return "source-diff-review";
  if (input.intent === "implement") return "implementation-request";
  if (input.intent === "explain") return "explanation";
  if (input.intent === "summarize") {
    return /\b(?:continue work|continuation|handoff|resume|remaining work|next safe action)\b/i.test(input.request ?? "")
      ? "continue-work-handoff"
      : "explanation";
  }
  if (input.sourceTypes.includes("test-output")) return "test-failure";
  if (input.sourceTypes.includes("build-output")) return "build-ci-failure";
  if (input.sourceTypes.includes("stack-trace")) return "runtime-exception";
  if (/\b(?:incident|outage|service degradation|production)\b/i.test(input.request ?? "")) return "operational-incident";
  return "runtime-exception";
}

export function selectScoringProfileV2(input: {
  readonly explicitProfile: ScoringProfile | null;
  readonly intent: Intent | null;
  readonly request: string | null;
  readonly sourceTypes: readonly ArtifactType[];
}): ScoringProfile {
  return profileFor(input);
}

function evidenceIds(evidence: readonly EvidenceSpan[], categories: readonly EvidenceSpan["category"][]): string[] {
  const selected = new Set(categories);
  return [...new Set(evidence.filter((span) => selected.has(span.category)).map((span) => span.id))];
}

function inlineCauseChain(sources: readonly Artifact[]): boolean {
  const marker = /--->|Caused by:|InnerException|The above exception was the direct cause of|During handling of the above exception|Suppressed:/i;
  const exception = /[A-Za-z_$][A-Za-z0-9_.$]*(?:Error|Exception)\b/;
  return sources.some((source) => {
    const lines = source.content.split(/\r?\n/);
    return lines.some((line, index) => marker.test(line)
      && lines.slice(index, index + 4).some((candidate) => exception.test(candidate)));
  });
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
): DerivedSignals {
  const categories = new Set(evidence.map((span) => span.category));
  const warningCodes = new Set(warnings.map((warning) => warning.code));
  const commands = relatedCommand(evidence, profile);
  const identity = targetIdentity(profile, snapshot, sources, evidence);
  const currentValidation = snapshot.validation.status === "passed"
    && snapshot.validation.boundTargetHash === snapshot.target.targetHash;
  const objective = evidence.some((span) =>
    span.category === "error-message" || span.category === "failing-test" || span.category === "exception-type"
      || span.category === "diff" || span.category === "code");
  const structural = categories.has("path") || categories.has("stack-frame")
    || categories.has("code") || categories.has("diff");
  const direct = evidence.length > 0;
  const contrast = evidence.some((span) => /\b(?:expected|actual|known-good|known-bad|before|after)\b/i.test(span.content));
  const decisive = inlineCauseChain(sources) || (categories.has("path") && categories.has("line-number"))
    || (categories.has("diff") && categories.has("code"));
  const commandFlags = commands.some((command) => /(?:\s--?\w|\bseed\b)/i.test(command.content));
  const repeated = snapshot.validation.resultEvidenceIds.length > 0 && snapshot.validation.status !== "not-run";
  const exactEvidence = evidence.every((span) => sources.some((source) => source.id === span.artifactId));
  const sourceOrDiff = sources.some((source) => source.type === "source" || source.type === "diff");
  const versionOrEnvironment = categories.has("version");
  const timestamp = categories.has("timestamp") || sources.some((source) => source.timestamp !== null);
  const uniqueEvidence = new Set(evidence.map((span) => span.id)).size === evidence.length;
  const truncated = warningCodes.has("truncated-input");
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
    R: [commands.length > 0, commandFlags, contrast, repeated],
    C: [structural, sourceOrDiff, null, identity],
    E: [snapshot.target.subject !== null || versionOrEnvironment, null, timestamp, null],
    V: [
      snapshot.validation.status !== "not-run" && snapshot.validation.status !== "unknown",
      snapshot.validation.resultEvidenceIds.length > 0,
      snapshot.validation.negativeTests,
      currentValidation,
    ],
    N: [direct, uniqueEvidence, evidence.length > 0 && evidence.length <= 512, !truncated],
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
    R: commands.map((command) => command.id),
    C: evidenceIds(evidence, ["path", "line-number", "stack-frame", "code", "diff"]),
    E: evidenceIds(evidence, ["timestamp", "version"]),
    V: [...snapshot.validation.resultEvidenceIds],
    N: [...new Set(evidence.map((span) => span.id))],
    T: [...new Set(snapshot.security.findings.flatMap((finding) => finding.evidenceIds))],
    H: [],
  };
  for (const fact of snapshot.facts) {
    evidenceByCriterion[fact.criterion] = [...new Set([
      ...evidenceByCriterion[fact.criterion],
      ...fact.evidenceIds,
    ])];
  }
  const missingSource = !exactEvidence || snapshot.security.findings.some((finding) => finding.code === "unverifiable-provenance");
  const wrongTarget = snapshot.security.findings.some((finding) => finding.code === "wrong-target");
  const decisiveContradiction = snapshot.security.findings.some((finding) => finding.code === "decisive-contradiction");
  const materialContradiction = snapshot.security.findings.some((finding) => finding.code === "material-contradiction");
  const mutation = snapshot.security.findings.some((finding) => finding.code === "protected-evidence-mutation");
  const hardGates: HardGateSignals = {
    wrongSubjectRevisionRunArtifact: wrongTarget,
    unverifiableDecisiveProvenance: missingSource,
    secretSensitiveContent: secret,
    untrustedContentUsedAsAuthority: injection,
    unresolvedDecisiveContradiction: decisiveContradiction ? "decisive" : materialContradiction ? "material" : "none",
    failedIntegrity: snapshot.integrity === "failed" || warningCodes.has("integrity-failure"),
    protectedEvidenceMutation: mutation,
    reasons: {},
    evidenceIds: {},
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
  };
  return { levels, evidenceByCriterion, hardGates, caps, currentValidation };
}

function rubricFor(profile: ScoringProfile, criterion: CriterionId): CriterionRubric {
  const applicability = getScoringProfile(profile).criteria.find((entry) => entry.criterion === criterion)?.applicability;
  if (applicability === undefined) throw new Error(`Profile ${profile} does not declare criterion ${criterion}.`);
  const items = CRITERION_LEVELS[criterion].map((description, index) => ({
    id: `${criterion.toLowerCase()}-${index + 1}`,
    description: `${PROFILE_PROVIDER_SPECS[profile].profile}: ${description}.`,
    applicability: applicability === "not-applicable" ? "not-applicable"
      : applicability === "optional" || index > 0 ? "optional"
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

function provenanceFor(sources: readonly Artifact[], evidence: readonly EvidenceSpan[]): EvidenceProvenance[] {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const entries: EvidenceProvenance[] = [];
  for (const span of evidence) {
    const source = byId.get(span.artifactId);
    if (source === undefined || entries.some((entry) => entry.evidenceId === span.id)) continue;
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

export function profileRubricHash(profile: ScoringProfile): string {
  return hashScoringSpec({
    version: PROFILE_RUBRIC_VERSION,
    provider: PROFILE_PROVIDER_SPECS[profile],
    rubrics: CriterionIdSchema.options.map((criterion) => rubricFor(profile, criterion)),
  });
}

export function scoreDeveloperWorkflowEvidence(input: ScoringProviderInput): SufficiencyV2Report {
  const parsed = ScoringProviderInputSchema.parse(input);
  const profile = selectScoringProfileV2({
    explicitProfile: parsed.snapshot.task.explicitProfile,
    intent: parsed.snapshot.task.intent,
    request: parsed.snapshot.task.request,
    sourceTypes: parsed.sources.map((source) => source.type),
  });
  const signals = deriveSignals(profile, parsed.snapshot, parsed.sources, parsed.evidence, parsed.warnings);
  const sourceSnapshotHash = hashScoringSpec({
    phase: parsed.phase,
    featureSnapshotHash: parsed.snapshot.snapshotHash,
    sources: parsed.sources.map((source) => ({ id: source.id, hash: source.hash })),
    evidence: [...new Set(parsed.evidence.map((span) => span.id))],
  });
  return scoreEvidenceSufficiencyV2({
    phase: parsed.phase,
    profile,
    rubricVersion: PROFILE_RUBRIC_VERSION,
    rubricHash: profileRubricHash(profile),
    lineage: {
      lineageId: parsed.snapshot.lineage.lineageId,
      sourceSnapshotHash,
      parentSnapshotHash: parsed.snapshot.lineage.parentSnapshotHash,
    },
    criteria: assessmentsFor(profile, signals, parsed.snapshot),
    hardGateSignals: signals.hardGates,
    capSignals: signals.caps,
    requestedAction: parsed.snapshot.action.requested,
    currentValidation: signals.currentValidation,
    explicitlyAuthorized: parsed.snapshot.action.explicitlyAuthorized,
    provenance: provenanceFor(parsed.sources, parsed.evidence),
  });
}
