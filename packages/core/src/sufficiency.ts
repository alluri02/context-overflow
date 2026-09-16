import { z } from "zod";
import { EvidenceIdSchema } from "./contracts.js";
import type { EvidenceSpan, Intent, Readiness } from "./contracts.js";
import type { BinaryWorkflowClassification } from "./workflow-contracts.js";
import { DescriptionSchema } from "./source.js";

export const SUFFICIENCY_LIMITS = Object.freeze({
  maxCitations: 8,
  maxNamedReferences: 16,
  maxChainMarkers: 256,
  chainPointerLines: 3,
});

export const SufficiencyRequirementIdSchema = z.enum([
  "failure-signal",
  "failure-type",
  "failure-location",
  "causal-chain",
  "implicated-source",
  "reproduction",
]);

export type SufficiencyRequirementId = z.infer<typeof SufficiencyRequirementIdSchema>;

export const SufficiencyStatusSchema = z.enum(["present", "partial", "absent"]);
export type SufficiencyStatus = z.infer<typeof SufficiencyStatusSchema>;

export const SufficiencyRequirementSchema = z.strictObject({
  id: SufficiencyRequirementIdSchema,
  label: DescriptionSchema,
  weight: z.number().int().min(0).max(100),
  status: SufficiencyStatusSchema,
  credit: z.number().min(0).max(100),
  observed: z.number().int().nonnegative(),
  satisfiedBy: z.array(EvidenceIdSchema).max(SUFFICIENCY_LIMITS.maxCitations),
  finding: DescriptionSchema,
  nextAction: DescriptionSchema.nullable(),
});

export type SufficiencyRequirement = z.infer<typeof SufficiencyRequirementSchema>;

export const NamedReferenceSchema = z.strictObject({
  reference: DescriptionSchema,
  basename: DescriptionSchema,
  occurrences: z.number().int().positive(),
  citedBy: z.array(EvidenceIdSchema).max(SUFFICIENCY_LIMITS.maxCitations),
});

export type NamedReference = z.infer<typeof NamedReferenceSchema>;

export const SufficiencyReportSchema = z.strictObject({
  method: z.literal("evidence-sufficiency-v1"),
  schemaVersion: z.literal(1),
  intent: z.enum(["diagnose", "explain", "summarize", "review", "implement"]).nullable(),
  profile: z.enum(["diagnose", "explain", "summarize", "review", "implement"]),
  profileSource: z.enum(["declared-intent", "default-diagnose", "escalated-to-diagnose"]),
  percent: z.number().int().min(0).max(100),
  score: z.number().min(0).max(1),
  verdict: z.enum(["insufficient", "partial", "sufficient"]),
  statement: DescriptionSchema,
  requirements: z.array(SufficiencyRequirementSchema).length(SufficiencyRequirementIdSchema.options.length),
  namedButAbsent: z.array(NamedReferenceSchema).max(SUFFICIENCY_LIMITS.maxNamedReferences),
  blockers: z.array(DescriptionSchema),
  uncertainty: z.literal(
    "Deterministic coverage of required evidence classes, not a probability, a confidence score, a correctness guarantee, or approval to send anything.",
  ),
}).superRefine((report, context) => {
  const total = report.requirements.reduce((sum, requirement) => sum + requirement.credit, 0);
  if (Math.round(total) !== report.percent) {
    context.addIssue({ code: "custom", path: ["percent"], message: "The score must be the exact sum of earned requirement credit." });
  }
  if (Math.abs(report.score * 100 - report.percent) > 0.5) {
    context.addIssue({ code: "custom", path: ["score"], message: "The fractional score must agree with the reported percentage." });
  }
  if (report.verdict === "sufficient" && (report.blockers.length > 0 || report.requirements.some((requirement) => requirement.status !== "present"))) {
    context.addIssue({ code: "custom", path: ["verdict"], message: "Sufficient requires every required evidence class present and no blocker." });
  }
});

export type SufficiencyReport = z.infer<typeof SufficiencyReportSchema>;

export interface SufficiencySource {
  readonly id: string;
  readonly name: string;
  readonly content: string;
}

export interface SufficiencyInput {
  readonly intent: Intent | null;
  readonly workflow?: BinaryWorkflowClassification;
  /**
   * How the intent was arrived at. Only an inferred intent may be escalated; an intent
   * the developer stated explicitly is always honoured.
   */
  readonly intentStatus?: "inferred" | "explicit" | "ambiguous" | "unknown";
  readonly sources: readonly SufficiencySource[];
  readonly evidence: readonly EvidenceSpan[];
  readonly readiness: Readiness;
  readonly integrity: "validated" | "unvalidated" | "failed";
}

const WEIGHTS: Readonly<Record<Intent, Readonly<Record<SufficiencyRequirementId, number>>>> = {
  diagnose: { "failure-signal": 20, "failure-type": 15, "failure-location": 16, "causal-chain": 25, "implicated-source": 16, reproduction: 8 },
  explain: { "failure-signal": 12, "failure-type": 18, "failure-location": 15, "causal-chain": 20, "implicated-source": 25, reproduction: 10 },
  summarize: { "failure-signal": 34, "failure-type": 20, "failure-location": 16, "causal-chain": 15, "implicated-source": 10, reproduction: 5 },
  review: { "failure-signal": 8, "failure-type": 10, "failure-location": 17, "causal-chain": 12, "implicated-source": 43, reproduction: 10 },
  implement: { "failure-signal": 8, "failure-type": 8, "failure-location": 12, "causal-chain": 10, "implicated-source": 47, reproduction: 15 },
};

const LABELS: Readonly<Record<SufficiencyRequirementId, string>> = {
  "failure-signal": "An observed failure signal",
  "failure-type": "The declared failure type",
  "failure-location": "The code location of the failure",
  "causal-chain": "The cause the failure points at",
  "implicated-source": "The source files the failure names",
  reproduction: "A command that reproduces the failure",
};

const CREDIT: Readonly<Record<SufficiencyStatus, number>> = { present: 1, partial: 0.5, absent: 0 };

// Declared causal-chain pointers across the common .NET, Java, Python and Node spellings.
const CHAIN_MARKER = /--->|Caused by:|InnerException|--- End of inner exception stack trace ---|The above exception was the direct cause of|During handling of the above exception|Suppressed:/g;
const ELISION_MARKER = /\.{3}\s*\d+\s+more\b|\[(?:stack\s+)?truncated\]|\belided\b|\bnot (?:captured|included|collected)\b|\btruncated by\b/gi;
const EXCEPTION_TOKEN = /[A-Za-z_$][A-Za-z0-9_.$]*(?:Error|Exception)\b/g;

// Only references that name an actual file participate in coverage. Fractions such as
// "1/3" and bare directories are paths to the extractor but are not artifacts to supply.
const NAMED_FILE = /\.(?:[cm]?[jt]sx?|pyi?|go|rs|cs|c|cc|cpp|cxx|h|hpp|java|kt|rb|php|sh|ps1|json|ya?ml|toml|xml|ini|config|log|txt|md|sql|vue|svelte|html|css|lock|so|dll|exe)$/i;

function cite(spans: readonly EvidenceSpan[]): string[] {
  return spans.slice(0, SUFFICIENCY_LIMITS.maxCitations).map((span) => span.id);
}

function normalizeReference(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function basenameOf(value: string): string {
  const normalized = normalizeReference(value);
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

interface ChainMarker {
  readonly sourceId: string;
  readonly offset: number;
  readonly pointer: string;
}

function chainMarkers(sources: readonly SufficiencySource[]): ChainMarker[] {
  const markers: ChainMarker[] = [];
  for (const source of sources) {
    for (const match of source.content.matchAll(CHAIN_MARKER)) {
      if (markers.length >= SUFFICIENCY_LIMITS.maxChainMarkers) {
        return markers;
      }
      const start = match.index + match[0].length;
      let end = start;
      for (let line = 0; line < SUFFICIENCY_LIMITS.chainPointerLines; line += 1) {
        const next = source.content.indexOf("\n", end);
        end = next === -1 ? source.content.length : next + 1;
        if (next === -1) {
          break;
        }
      }
      markers.push({ sourceId: source.id, offset: match.index, pointer: source.content.slice(start, end) });
    }
  }
  return markers;
}

function exceptionTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of text.matchAll(EXCEPTION_TOKEN)) {
    tokens.add(match[0]);
  }
  return tokens;
}

interface ChainAnalysis {
  readonly declared: number;
  readonly resolvedInline: number;
  readonly resolvedElsewhere: number;
  readonly dangling: number;
  readonly elisions: number;
}

function analyzeChain(sources: readonly SufficiencySource[]): ChainAnalysis {
  const markers = chainMarkers(sources);
  const byId = new Map(sources.map((source) => [source.id, source]));
  let elisions = 0;
  for (const source of sources) {
    for (const _ of source.content.matchAll(ELISION_MARKER)) {
      elisions += 1;
    }
  }
  let resolvedInline = 0;
  let resolvedElsewhere = 0;
  let dangling = 0;
  for (const marker of markers) {
    if (exceptionTokens(marker.pointer).size > 0) {
      resolvedInline += 1;
      continue;
    }
    // A dangling pointer only resolves when some OTHER supplied artifact contributes a
    // failure type that the pointing source did not already state before the marker.
    const own = byId.get(marker.sourceId);
    const known = own === undefined ? new Set<string>() : exceptionTokens(own.content.slice(0, marker.offset));
    const elsewhere = new Set<string>();
    for (const source of sources) {
      if (source.id === marker.sourceId) {
        continue;
      }
      for (const token of exceptionTokens(source.content)) {
        if (!known.has(token)) {
          elsewhere.add(token);
        }
      }
    }
    if (elsewhere.size > 0) {
      resolvedElsewhere += 1;
    } else {
      dangling += 1;
    }
  }
  return { declared: markers.length, resolvedInline, resolvedElsewhere, dangling, elisions };
}

interface Reference {
  reference: string;
  basename: string;
  occurrences: number;
  citedBy: string[];
  covered: boolean;
}

function collectReferences(input: SufficiencyInput): Reference[] {
  const supplied = new Set<string>();
  for (const source of input.sources) {
    supplied.add(basenameOf(source.name));
    supplied.add(basenameOf(source.id));
    supplied.add(normalizeReference(source.name));
  }
  const references = new Map<string, Reference>();
  for (const span of input.evidence) {
    if (span.category !== "path") {
      continue;
    }
    const normalized = normalizeReference(span.content);
    const basename = basenameOf(span.content);
    if (basename.length === 0 || !NAMED_FILE.test(basename)) {
      continue;
    }
    const existing = references.get(normalized);
    if (existing === undefined) {
      const covered = supplied.has(basename)
        || [...supplied].some((value) => value.length > 0 && (value.endsWith(`/${normalized}`) || normalized.endsWith(`/${value}`)));
      references.set(normalized, { reference: span.content, basename, occurrences: 1, citedBy: [span.id], covered });
      continue;
    }
    existing.occurrences += 1;
    if (existing.citedBy.length < SUFFICIENCY_LIMITS.maxCitations) {
      existing.citedBy.push(span.id);
    }
  }
  return [...references.values()].sort((left, right) =>
    right.occurrences - left.occurrences || left.reference.localeCompare(right.reference));
}

function blockersFor(input: SufficiencyInput): string[] {
  const blockers: string[] = [];
  if (input.integrity !== "validated") {
    blockers.push("Source and payload integrity is not validated, so no coverage claim about this context can be trusted.");
  }
  if (input.readiness.status !== "ready") {
    for (const reason of input.readiness.reasons) {
      blockers.push(reason);
    }
  }
  return blockers;
}

function missingAssertionValue(sources: readonly SufficiencySource[]): "expected" | "received" | null {
  let expected = false;
  let received = false;
  for (const source of sources) {
    expected ||= /^[ \t]*Expected:(?:[ \t]|$)/m.test(source.content);
    received ||= /^[ \t]*Received:(?:[ \t]|$)/m.test(source.content);
  }
  return expected === received ? null : expected ? "received" : "expected";
}

const FAILURE_CATEGORIES: ReadonlySet<string> = new Set(["error-message", "exception-type", "stack-frame", "failing-test"]);

/**
 * Decide which evidence profile to score against.
 *
 * "Fix this error" is the most common phrasing a developer uses, and it classifies as
 * implement. The implement profile weights the source files a change touches far above
 * the causal chain, and a pasted stack trace trivially satisfies that, so a failure with
 * no recoverable cause would score as sufficient and permit a code change. A fix for a
 * failure cannot be grounded without first diagnosing it, so an inferred non-diagnostic
 * intent escalates when failure evidence is present. The escalation is reported through
 * profileSource rather than performed silently, and an explicitly stated intent is never
 * escalated.
 */
function resolveProfile(input: SufficiencyInput): {
  profile: Intent;
  profileSource: SufficiencyReport["profileSource"];
} {
  if (input.intent === null) {
    return { profile: "diagnose", profileSource: "default-diagnose" };
  }
  const escalate = input.intentStatus === "inferred"
    && input.intent !== "diagnose"
    && input.evidence.some((span) => FAILURE_CATEGORIES.has(span.category));
  return escalate
    ? { profile: "diagnose", profileSource: "escalated-to-diagnose" }
    : { profile: input.intent, profileSource: "declared-intent" };
}

export function scoreSufficiency(input: SufficiencyInput): SufficiencyReport {
  const { profile, profileSource } = resolveProfile(input);
  const weights = WEIGHTS[profile];
  const byCategory = new Map<string, EvidenceSpan[]>();
  for (const span of input.evidence) {
    const bucket = byCategory.get(span.category);
    if (bucket === undefined) {
      byCategory.set(span.category, [span]);
    } else {
      bucket.push(span);
    }
  }
  const of = (category: string): EvidenceSpan[] => byCategory.get(category) ?? [];
  const chain = analyzeChain(input.sources);
  const references = collectReferences(input);
  const absent = references.filter((reference) => !reference.covered);
  const covered = references.length - absent.length;
  const signals = [...of("error-message"), ...of("failing-test")];
  const types = of("exception-type");
  const frames = of("stack-frame");
  const paths = of("path");
  const lines = of("line-number");
  const commands = of("command");
  const chainBroken = chain.dangling > 0 || (chain.declared === 0 && chain.elisions > 0);
  const assertionGap = missingAssertionValue(input.sources);

  const draft: Omit<SufficiencyRequirement, "weight" | "credit" | "label">[] = [
    signals.length > 0
      ? { id: "failure-signal", status: "present", observed: signals.length, satisfiedBy: cite(signals), finding: `${signals.length} observed error or failing-test line(s) are present.`, nextAction: null }
      : { id: "failure-signal", status: "absent", observed: 0, satisfiedBy: [], finding: "no observed failure line is present in the context you provided.", nextAction: "Supply the log, test output, or console transcript that actually recorded the failure." },
    types.length > 0
      ? { id: "failure-type", status: "present", observed: types.length, satisfiedBy: cite(types), finding: `${types.length} declared error or exception type(s) are present.`, nextAction: null }
      : { id: "failure-type", status: "absent", observed: 0, satisfiedBy: [], finding: "no error or exception type is declared anywhere in the context you provided.", nextAction: "Supply the unhandled exception or diagnostic code, not only a prose description of the symptom." },
    frames.length > 0 && !chainBroken
      ? { id: "failure-location", status: "present", observed: frames.length, satisfiedBy: cite(frames), finding: `${frames.length} stack frame(s) locate the failure in code.`, nextAction: null }
      : frames.length > 0
        ? { id: "failure-location", status: "partial", observed: frames.length, satisfiedBy: cite(frames), finding: "the outermost frames are present, but the trace is elided before the frame that actually failed.", nextAction: "Supply the unrotated or untruncated trace so the innermost frame is visible." }
        : paths.length > 0 && lines.length > 0
          ? { id: "failure-location", status: "partial", observed: paths.length, satisfiedBy: cite(paths), finding: "file and line coordinates are present, but no stack frame ties them to the failure.", nextAction: "Supply the stack trace that produced these coordinates." }
          : { id: "failure-location", status: "absent", observed: 0, satisfiedBy: [], finding: "nothing in the context you provided locates the failure in code.", nextAction: "Supply a stack trace or a compiler diagnostic with file and line coordinates." },
    chain.declared > 0 && chain.dangling === 0
      ? { id: "causal-chain", status: "present", observed: chain.declared, satisfiedBy: cite(types), finding: `${chain.declared} declared causal link(s) resolve to a failure type that is present.`, nextAction: null }
      : chain.declared > 0 && chain.resolvedInline + chain.resolvedElsewhere > 0
        ? { id: "causal-chain", status: "partial", observed: chain.declared, satisfiedBy: cite(types), finding: `${chain.dangling} of ${chain.declared} declared causal link(s) point at a failure that is not present in the context you provided.`, nextAction: "Supply the remaining inner exception detail before accepting a root cause." }
        : chain.declared > 0
          ? { id: "causal-chain", status: "absent", observed: chain.declared, satisfiedBy: [], finding: "the inner exception this failure points at is not present in the context you provided.", nextAction: "Fetch the elided inner exception detail; the outer exception alone cannot identify the cause." }
          : chain.elisions > 0
            ? { id: "causal-chain", status: "absent", observed: chain.elisions, satisfiedBy: [], finding: "the context you provided is explicitly elided or truncated where the cause would appear.", nextAction: "Supply the unelided region named by the truncation marker." }
            : signals.length > 0 || types.length > 0
              ? { id: "causal-chain", status: "partial", observed: 0, satisfiedBy: [], finding: "only an outermost failure is present; no causal link is declared, so a deeper cause cannot be ruled in or out.", nextAction: assertionGap === null
                ? "Confirm whether an inner exception or upstream failure was recorded elsewhere."
                : `Supply the captured assertion's ${assertionGap} value directly or through read-only retrieval; do not rerun the test or infer the missing value.` }
              : { id: "causal-chain", status: "absent", observed: 0, satisfiedBy: [], finding: "no failure at all is recorded, so there is no cause to follow.", nextAction: "Supply the diagnostic output that recorded the failure." },
    references.length === 0
      ? { id: "implicated-source", status: "absent", observed: 0, satisfiedBy: [], finding: "no source file is named by the captured failure, so the implicated code cannot be located.", nextAction: "Supply a trace or diagnostic that names the files involved." }
      : absent.length === 0
        ? { id: "implicated-source", status: "present", observed: references.length, satisfiedBy: cite(paths), finding: `all ${references.length} file(s) named by the failure are supplied as sources.`, nextAction: null }
        : covered > 0
          ? { id: "implicated-source", status: "partial", observed: references.length, satisfiedBy: cite(paths), finding: `${absent.length} of ${references.length} file(s) named by the failure are not in the context you provided, starting with ${absent[0]?.reference ?? ""}.`, nextAction: `Add ${absent.slice(0, 3).map((entry) => entry.reference).join(", ")}.` }
          : { id: "implicated-source", status: "absent", observed: references.length, satisfiedBy: cite(paths), finding: `the failure names ${references.length} file(s) and none of them are in the context you provided, starting with ${absent[0]?.reference ?? ""}.`, nextAction: `Add ${absent.slice(0, 3).map((entry) => entry.reference).join(", ")}.` },
    commands.length > 0
      ? { id: "reproduction", status: "present", observed: commands.length, satisfiedBy: cite(commands), finding: `${commands.length} recorded command(s) show how the failure was produced.`, nextAction: null }
      : { id: "reproduction", status: "absent", observed: 0, satisfiedBy: [], finding: "no command that reproduces the failure is present in the context you provided.", nextAction: "Supply the exact invocation, including flags and environment, that produced this run." },
  ];

  const requirements = draft.map((entry) => SufficiencyRequirementSchema.parse({
    ...entry,
    label: LABELS[entry.id],
    weight: weights[entry.id],
    credit: weights[entry.id] * CREDIT[entry.status],
  }));
  const blockers = blockersFor(input);
  const percent = Math.round(requirements.reduce((sum, requirement) => sum + requirement.credit, 0));
  const complete = requirements.every((requirement) => requirement.status === "present");
  const verdict = complete && blockers.length === 0 ? "sufficient" : percent >= 60 ? "partial" : "insufficient";
  const gap = [...requirements]
    .filter((requirement) => requirement.status !== "present")
    .sort((left, right) => right.weight - left.weight || left.id.localeCompare(right.id))[0];
  const statement = gap !== undefined
    ? `Evidence sufficiency: ${percent}% — ${gap.finding}`
    : blockers[0] !== undefined
      ? `Evidence sufficiency: ${percent}% — ${blockers[0]}`
      : `Evidence sufficiency: ${percent}% — every required class of evidence for a ${profile} task is present and cited.`;

  return SufficiencyReportSchema.parse({
    method: "evidence-sufficiency-v1",
    schemaVersion: 1,
    intent: input.intent,
    profile,
    profileSource,
    percent,
    score: percent / 100,
    verdict,
    statement,
    requirements,
    namedButAbsent: absent.slice(0, SUFFICIENCY_LIMITS.maxNamedReferences).map((entry) => NamedReferenceSchema.parse({
      reference: entry.reference,
      basename: entry.basename,
      occurrences: entry.occurrences,
      citedBy: entry.citedBy,
    })),
    blockers,
    uncertainty: "Deterministic coverage of required evidence classes, not a probability, a confidence score, a correctness guarantee, or approval to send anything.",
  });
}

export function formatSufficiency(report: SufficiencyReport): string {
  const bar = "#".repeat(Math.round(report.percent / 5)).padEnd(20, ".");
  return [
    report.statement,
    `[${bar}] ${report.percent}% (${report.verdict}); profile ${report.profile} (${report.profileSource}).`,
    ...report.requirements.map((requirement) =>
      `  ${requirement.status === "present" ? "+" : requirement.status === "partial" ? "~" : "!"} ${requirement.label} (${requirement.weight} pts): ${requirement.status} - ${requirement.finding}`),
    ...(report.namedButAbsent.length === 0
      ? []
      : ["  Named in the evidence but absent from the context:",
        ...report.namedButAbsent.map((entry) => `    - ${entry.reference} (${entry.occurrences} reference(s))`)]),
    ...report.blockers.map((blocker) => `  ! ${blocker}`),
    report.uncertainty,
  ].join("\n");
}

export const SufficiencyDeltaSchema = z.strictObject({
  before: z.number().int().min(0).max(100),
  after: z.number().int().min(0).max(100),
  delta: z.number().int().min(-100).max(100),
  resolved: z.array(SufficiencyRequirementIdSchema),
  regressed: z.array(SufficiencyRequirementIdSchema),
  suppliedReferences: z.array(DescriptionSchema),
});

export type SufficiencyDelta = z.infer<typeof SufficiencyDeltaSchema>;

export function compareSufficiency(before: SufficiencyReport, after: SufficiencyReport): SufficiencyDelta {
  const order = new Map(before.requirements.map((requirement) => [requirement.id, requirement.status]));
  const rank: Record<SufficiencyStatus, number> = { absent: 0, partial: 1, present: 2 };
  const stillAbsent = new Set(after.namedButAbsent.map((entry) => normalizeReference(entry.reference)));
  return SufficiencyDeltaSchema.parse({
    before: before.percent,
    after: after.percent,
    delta: after.percent - before.percent,
    resolved: after.requirements.filter((requirement) => rank[requirement.status] > rank[order.get(requirement.id) ?? "absent"]).map((requirement) => requirement.id),
    regressed: after.requirements.filter((requirement) => rank[requirement.status] < rank[order.get(requirement.id) ?? "absent"]).map((requirement) => requirement.id),
    suppliedReferences: before.namedButAbsent
      .filter((entry) => !stillAbsent.has(normalizeReference(entry.reference)))
      .map((entry) => entry.reference),
  });
}
