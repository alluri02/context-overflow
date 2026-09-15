import { z } from "zod";
import type { EvidenceLedger, EvidenceSpan } from "@context-overflow/core";

const KnownCountSchema = z.strictObject({ known: z.boolean(), value: z.number().int().nonnegative().nullable() });

export const DiagnosticFailureSchema = z.strictObject({
  id: z.string().regex(/^failure:\d+$/),
  sourceId: z.string().min(1),
  evidenceIds: z.array(z.string().min(1)).min(1),
  messages: z.array(z.string().min(1)),
  exceptionTypes: z.array(z.string().min(1)),
  assertions: z.array(z.strictObject({ expected: z.string().min(1), actual: z.string().min(1) })),
  frames: z.array(z.string().min(1)),
  nestedCauses: z.array(z.strictObject({ type: z.string().min(1), message: z.string() })),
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

function countFromText(text: string): number | null {
  const matches = [
    /Tests\s+(\d+)\s+failed/i,
    /Test Files\s+(\d+)\s+failed/i,
    /(?:failures?|failed)\s*[:=]\s*(\d+)/i,
  ];
  for (const pattern of matches) {
    const match = pattern.exec(text);
    if (match?.[1] !== undefined) return Number(match[1]);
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

function nestedCauses(spans: readonly EvidenceSpan[]): { type: string; message: string }[] {
  return spans.filter((span) => span.category === "error-message").flatMap((span) => {
    const match = /^\s*Caused by:\s+([\w.$]+(?:Exception|Error))(?::\s*(.*))?$/i.exec(span.content);
    return match?.[1] === undefined ? [] : [{ type: match[1], message: match[2] ?? "" }];
  });
}

export function parseDiagnosticFacts(ledger: EvidenceLedger): DiagnosticFacts {
  const text = ledger.intake.sources.map(({ artifact }) => artifact.content).join("\n");
  const target = familyOf(text);
  const diagnostic = ledger.evidence.filter((span) => ["error-message", "exception-type", "failing-test", "stack-frame"].includes(span.category));
  const boundaries = diagnostic.filter((span) => span.category === "failing-test");
  const rootMessages = diagnostic.filter((span) => span.category === "error-message" && !/^\s*Caused by:/i.test(span.content));
  const fallback = boundaries.length === 0
    ? rootMessages.length > 0
      ? rootMessages
      : diagnostic.filter((span) => span.category === "exception-type")
    : boundaries;
  const failures: DiagnosticFailure[] = [];
  fallback.forEach((boundary, index) => {
    const next = fallback[index + 1];
    const end = next?.range.utf16.start ?? Number.MAX_SAFE_INTEGER;
    const related = spansBetween(diagnostic, boundary.range.utf16.start, end, boundary.artifactId);
    const failureSpans = related.length > 0 ? related : [boundary];
    failures.push({
      id: `failure:${index + 1}`, sourceId: boundary.artifactId,
      evidenceIds: [...new Set(failureSpans.map((span) => span.id))],
      messages: failureSpans.filter((span) => span.category === "error-message").map((span) => span.content),
      exceptionTypes: failureSpans.filter((span) => span.category === "exception-type").map((span) => span.content),
      assertions: assertionValues(failureSpans),
      frames: failureSpans.filter((span) => span.category === "stack-frame").map((span) => span.content),
      nestedCauses: nestedCauses(failureSpans),
    });
  });
  const reported = countFromText(text);
  const complete = !ledger.warnings.some((warning) => warning.code === "truncated-stack-trace")
    && !/(?:output|stack|trace)\s+(?:truncated|omitted)|\.\.\.\s*\d+\s+more/i.test(text);
  return DiagnosticFactsSchema.parse({
    method: "diagnostic-facts-v1", target, supported: target !== "unsupported", complete,
    completenessReason: complete ? "No explicit truncation marker was observed." : "An explicit truncation or omitted-frame marker was observed.",
    failures, reportedFailureCount: { known: reported !== null, value: reported }, parsedFailureCount: failures.length,
    metadata: {
      command: ledger.evidence.find((span) => span.category === "command")?.content ?? null,
      exitCode: (() => { const match = /(?:exit code|exit status)\s*[:=]?\s*(-?\d+)/i.exec(text); return match?.[1] === undefined ? null : Number(match[1]); })(),
    },
  });
}