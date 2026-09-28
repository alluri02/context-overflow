import { z } from "zod";
import type { EvidenceLedger, EvidenceSpan } from "@context-overflow/core";

const KnownCountSchema = z.strictObject({
  known: z.boolean(),
  value: z.number().int().nonnegative().nullable(),
  unit: z.enum(["failures", "test-files", "unknown"]),
});

export const DiagnosticFailureSchema = z.strictObject({
  id: z.string().regex(/^failure:\d+$/),
  sourceId: z.string().min(1),
  evidenceIds: z.array(z.string().min(1)).min(1),
  messages: z.array(z.string().min(1)),
  exceptionTypes: z.array(z.string().min(1)),
  assertions: z.array(z.strictObject({ expected: z.string().min(1), actual: z.string().min(1) })),
  frames: z.array(z.string().min(1)),
  nestedCauses: z.array(z.strictObject({ type: z.string().min(1), message: z.string() })),
  causalSignals: z.array(z.strictObject({
    kind: z.enum(["nested-cause", "compiler-diagnostic", "infrastructure-cause", "assertion-symptom"]),
    evidenceIds: z.array(z.string().min(1)).min(1),
  })).default([]),
});

export const DiagnosticFactsSchema = z.strictObject({
  method: z.literal("diagnostic-facts-v1"),
  target: z.enum(["vitest", "node-v8", "python", "go", "rust", "jvm", "dotnet", "cpp-gdb", "generic", "unsupported"]),
  supported: z.boolean(),
  complete: z.boolean(),
  completenessReason: z.string().min(1),
  failures: z.array(DiagnosticFailureSchema),
  reportedFailureCount: KnownCountSchema,
  parsedFailureCount: z.number().int().nonnegative(),
  metadata: z.strictObject({ command: z.string().nullable(), exitCode: z.number().int().nullable() }),
});

export type DiagnosticFailure = z.infer<typeof DiagnosticFailureSchema>;
export type DiagnosticFacts = z.infer<typeof DiagnosticFactsSchema>;

interface DiagnosticParser {
  readonly id: DiagnosticFacts["target"];
  readonly specificity: number;
  readonly admit: (text: string) => boolean;
}

const PARSERS: readonly DiagnosticParser[] = [
  { id: "vitest", specificity: 100, admit: (text) => /(?:vitest|Test Files\s+\d+\s+failed|FAIL\s+\S+\.(?:test|spec)\.)/i.test(text) },
  { id: "node-v8", specificity: 90, admit: (text) => /^\s*at .+\(.+\)$/m.test(text) && /(?:node|ERR_[A-Z0-9_]+)/.test(text) },
  { id: "python", specificity: 80, admit: (text) => /Traceback \(most recent call last\):|^\s*(?:FAILED|ERROR)\s+\S+/m.test(text) },
  { id: "go", specificity: 80, admit: (text) => /--- FAIL:|panic:/.test(text) },
  { id: "rust", specificity: 80, admit: (text) => /thread '.+' panicked at|panicked at/.test(text) },
  { id: "dotnet", specificity: 80, admit: (text) => /System\.[A-Za-z][\w.]*Exception:|at .+ in .+:line \d+/m.test(text) },
  { id: "jvm", specificity: 80, admit: (text) => /Exception in thread|\bat [\w.$]+\([^)]*\.java:\d+\)/.test(text) },
  { id: "cpp-gdb", specificity: 80, admit: (text) => /Program received signal|Assertion `.+` failed|^#\d+\s+/m.test(text) },
];

function selectedParser(text: string): DiagnosticParser | undefined {
  return [...PARSERS].filter((parser) => parser.admit(text)).sort((left, right) => right.specificity - left.specificity)[0];
}

function familyOf(text: string): DiagnosticFacts["target"] {
  return selectedParser(text)?.id ?? (/(?:ERROR|FAIL|Exception|panic|assertion failed)/i.test(text) ? "generic" : "unsupported");
}

function countFromText(text: string): { value: number; unit: "failures" | "test-files" } | null {
  const testFiles = /Test Files\s+(\d+)\s+failed/i.exec(text);
  if (testFiles?.[1] !== undefined) return { value: Number(testFiles[1]), unit: "test-files" };
  const failures = /Tests\s+(\d+)\s+failed|(?:failures?|failed)\s*[:=]\s*(\d+)/i.exec(text);
  if (failures !== null) {
    const value = failures[1] ?? failures[2];
    if (value !== undefined) return { value: Number(value), unit: "failures" };
  }
  return null;
}

function spansBetween(spans: readonly EvidenceSpan[], start: number, end: number, sourceId: string): EvidenceSpan[] {
  return spans.filter((span) => span.artifactId === sourceId && span.range.utf16.start >= start && span.range.utf16.start < end);
}

function assertionValues(spans: readonly EvidenceSpan[]): { expected: string; actual: string }[] {
  const lines = spans.filter((span) => span.category === "error-message").map((span) => span.content.trim());
  const expected = lines.find((line) => /^(?:Expected|Want):/i.test(line))?.replace(/^(?:Expected|Want):\s*/i, "");
  const actual = lines.find((line) => /^(?:Received|Actual|Got):/i.test(line))?.replace(/^(?:Received|Actual|Got):\s*/i, "");
  if (expected !== undefined && actual !== undefined) return [{ expected, actual }];
  for (const line of lines) {
    const paired = /^(?:expected|want|assert(?:ion)?)[\s:=]+(.+?)[,;]\s*(?:actual|got|received)[\s:=]+(.+)$/i.exec(line);
    if (paired?.[1] !== undefined && paired[2] !== undefined) return [{ expected: paired[1], actual: paired[2] }];
  }

  return [];
}

function isAssertionDetail(content: string): boolean {
  const line = content.trim();
  return /^(?:Expected|Received|Actual|Got|Want):/i.test(line)
    || /^(?:expected|want|assert(?:ion)?)[\s:=]+.+?[,;]\s*(?:actual|got|received)[\s:=]+.+$/i.test(line);
}

function nestedCauses(spans: readonly EvidenceSpan[]): { type: string; message: string }[] {
  return spans.filter((span) => span.category === "error-message").flatMap((span) => {
    const match = /^\s*Caused by:\s+([\w.$]+(?:Exception|Error))(?::\s*(.*))?$/i.exec(span.content);
    return match?.[1] === undefined ? [] : [{ type: match[1], message: match[2] ?? "" }];
  });
}

function causalSignals(spans: readonly EvidenceSpan[]): DiagnosticFailure["causalSignals"] {
  const signals: DiagnosticFailure["causalSignals"] = [];
  for (const span of spans) {
    if (span.category !== "error-message") continue;
    const content = span.content.trim();
    const kind = /^Caused by:\s+[\w.$]+(?:Exception|Error)\b/i.test(content)
      ? "nested-cause" as const
      : /\berror\s+[A-Z]{1,8}\d+\b/.test(content)
        && /(?:[A-Za-z0-9_.-]+\.[A-Za-z0-9]+)\(\d+,\d+\)/.test(content)
        ? "compiler-diagnostic" as const
        : /\b(?:connection refused|timed out|permission denied|rate limit|disk full|out of memory)\b/i.test(content)
          ? "infrastructure-cause" as const : null;
    if (kind !== null) signals.push({ kind, evidenceIds: [span.id] });
  }
  if (assertionValues(spans).length > 0) {
    const evidenceIds = spans.filter((span) => span.category === "error-message"
      && (isAssertionDetail(span.content)
        || /\b(?:AssertionError|assertion failed|values? differ|mismatch)\b/i.test(span.content)))
      .map((span) => span.id);
    if (evidenceIds.length > 0) signals.push({
      kind: "assertion-symptom",
      evidenceIds: [...new Set(evidenceIds)],
    });
  }
  return signals;
}

function parseSourceFacts(
  sourceId: string,
  text: string,
  spans: readonly EvidenceSpan[],
  warnings: EvidenceLedger["warnings"],
): Omit<DiagnosticFacts, "method"> {
  const target = familyOf(text);
  const diagnostic = spans
    .filter((span) => span.artifactId === sourceId
      && ["error-message", "exception-type", "failing-test", "stack-frame"].includes(span.category))
    .sort((left, right) => left.range.utf16.start - right.range.utf16.start);
  const boundaries = diagnostic.filter((span) => span.category === "failing-test");
  // "The above error occurred in ..." (React and similar) annotates the preceding error.
  const continuation = (content: string) => /^\s*The above error\b/i.test(content);
  const rootMessages = diagnostic.filter((span) => span.category === "error-message"
    && !/^\s*Caused by:/i.test(span.content) && !isAssertionDetail(span.content) && !continuation(span.content));
  const fallback = boundaries.length > 0
    ? boundaries
    : rootMessages.length > 0
      ? rootMessages
      : diagnostic.filter((span) => span.category === "exception-type");
  const assertionRoot = fallback.length === 0
    ? diagnostic.find((span) => span.category === "error-message" && isAssertionDetail(span.content))
    : undefined;
  const roots = assertionRoot === undefined ? fallback : [assertionRoot];
  const drafts: DiagnosticFailure[] = roots.map((boundary, index) => {
    const next = roots[index + 1];
    const end = next?.range.utf16.start ?? Number.MAX_SAFE_INTEGER;
    const related = spansBetween(diagnostic, boundary.range.utf16.start, end, sourceId);
    const failureSpans = related.length > 0 ? related : [boundary];
    return {
      id: `failure:${index + 1}`, sourceId,
      evidenceIds: [...new Set(failureSpans.map((span) => span.id))],
      messages: failureSpans.filter((span) => span.category === "error-message").map((span) => span.content),
      exceptionTypes: failureSpans.filter((span) => span.category === "exception-type").map((span) => span.content),
      assertions: assertionValues(failureSpans),
      frames: failureSpans.filter((span) => span.category === "stack-frame").map((span) => span.content),
      nestedCauses: nestedCauses(failureSpans),
      causalSignals: causalSignals(failureSpans),
    };
  });
  // A console often prints an error's one-line summary before its expanded stack. A copy with
  // no frames whose message recurs with frames is the same failure, not a second one.
  const withFrames = new Set(drafts.filter(({ frames }) => frames.length > 0)
    .flatMap(({ messages }) => messages.map((message) => message.trim())));
  const failures = drafts
    .filter(({ frames, messages }) => frames.length > 0 || messages.length === 0
      || !messages.every((message) => withFrames.has(message.trim())))
    .map((failure, index) => ({ ...failure, id: `failure:${index + 1}` }));
  const reported = countFromText(text);
  const complete = !warnings.some((warning) => warning.code === "truncated-stack-trace")
    && !/(?:output|stack|trace)\s+(?:truncated|omitted)|\.\.\.\s*\d+\s+more/i.test(text);
  return {
    target,
    supported: target !== "unsupported",
    complete,
    completenessReason: complete ? "No explicit truncation marker was observed." : "An explicit truncation or omitted-frame marker was observed.",
    failures,
    reportedFailureCount: {
      known: reported !== null && target !== "unsupported",
      value: reported !== null && target !== "unsupported" ? reported.value : null,
      unit: reported?.unit ?? "unknown",
    },
    parsedFailureCount: failures.length,
    metadata: {
      command: spans.find((span) => span.artifactId === sourceId && span.category === "command")?.content ?? null,
      exitCode: (() => {
        const match = /(?:exit code|exit status)\s*[:=]?\s*(-?\d+)/i.exec(text);
        return match?.[1] === undefined ? null : Number(match[1]);
      })(),
    },
  };
}

const DIAGNOSTIC_ARTIFACT_TYPES: ReadonlySet<string> = new Set(["test-output", "build-output", "stack-trace", "log"]);

// A source file or diff attached as evidence records code, not a run. Statements in it such
// as `throw new Error(...)` are not observed failures, so it contributes none.
function isCodeOnlyArtifact(classification: EvidenceLedger["intake"]["sources"][number]["classification"]): boolean {
  const types = classification.candidates.map(({ type }) => type);
  return types.length > 0
    && types.every((type) => type === "source" || type === "diff")
    && !types.some((type) => DIAGNOSTIC_ARTIFACT_TYPES.has(type));
}

export function parseDiagnosticFacts(ledger: EvidenceLedger): DiagnosticFacts {
  const sourceFacts = ledger.intake.sources.map(({ artifact, classification }) => parseSourceFacts(
    artifact.id,
    artifact.content,
    isCodeOnlyArtifact(classification) ? [] : ledger.evidence,
    ledger.warnings.filter((warning) => warning.source.artifactId === artifact.id),
  ));
  const targets = [...new Set(sourceFacts.map((facts) => facts.target))];
  const target = targets.length === 1 ? targets[0]! : targets.length === 0 ? "unsupported" : "generic";
  const supported = sourceFacts.length > 0 && sourceFacts.every((facts) => facts.supported);
  const units = [...new Set(sourceFacts.filter((facts) => facts.reportedFailureCount.known).map((facts) => facts.reportedFailureCount.unit))];
  const reportedValue = units.length === 1
    ? sourceFacts.filter((facts) => facts.reportedFailureCount.known)
      .reduce((sum, facts) => sum + (facts.reportedFailureCount.value ?? 0), 0)
    : null;
  const failures = sourceFacts.flatMap((facts) => facts.failures).map((failure, index) => ({
    ...failure,
    id: `failure:${index + 1}`,
  }));
  const complete = sourceFacts.length > 0 && sourceFacts.every((facts) => facts.complete);
  return DiagnosticFactsSchema.parse({
    method: "diagnostic-facts-v1",
    target,
    supported,
    complete,
    completenessReason: complete ? "No explicit truncation marker was observed." : "An explicit truncation or omitted-frame marker was observed.",
    failures,
    reportedFailureCount: {
      known: supported && units.length === 1,
      value: supported && units.length === 1 ? reportedValue : null,
      unit: units.length === 1 ? units[0] : "unknown",
    },
    parsedFailureCount: failures.length,
    metadata: {
      command: sourceFacts.find((facts) => facts.metadata.command !== null)?.metadata.command ?? null,
      exitCode: sourceFacts.find((facts) => facts.metadata.exitCode !== null)?.metadata.exitCode ?? null,
    },
  });
}
