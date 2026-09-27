import {
  ArtifactClassificationSchema,
  KnownArtifactTypeSchema,
  TextSchema,
} from "@context-overflow/core";
import type { ArtifactClassification, KnownArtifactType } from "@context-overflow/core";

type Rule = {
  readonly type: KnownArtifactType;
  readonly signal: string;
} & ({ readonly pattern: RegExp } | { readonly lineMatches: (line: string) => boolean });

function isPytestSummary(line: string): boolean {
  return /^=+[ \t]/.test(line) && line.endsWith("=")
    && /\b\d+ (?:failed|passed|errors?|skipped|xfailed|xpassed)\b/i.test(line);
}

function isDotnetStackFrame(line: string): boolean {
  const prefix = /^[ \t]+at[ \t]/.exec(line);
  if (prefix === null) {
    return false;
  }
  const separator = line.indexOf(" in ", prefix[0].length);
  const location = line.lastIndexOf(":line ");
  return separator > prefix[0].length && location > separator + 4
    && /^\d+[ \t]*$/.test(line.slice(location + 6));
}

// Keep repetitions disjoint: overlapping whitespace/wildcard runs can backtrack quadratically.
const rules: readonly Rule[] = [
  { type: "test-output", signal: "test-summary", pattern: /^(?:Test (?:Suites|Files|Cases)|Tests):[ \t][^\n]*\b(?:failed|passed|skipped|total)\b/im },
  { type: "test-output", signal: "tap-header", pattern: /^TAP version \d+[ \t]*$/m },
  { type: "test-output", signal: "tap-result", pattern: /^(?:not )?ok \d+(?:[ \t-]|$)/m },
  { type: "test-output", signal: "pytest-summary", lineMatches: isPytestSummary },
  { type: "test-output", signal: "dotnet-test-summary", pattern: /^(?:Failed!|Passed!)[ \t][^\n]*\bTotal:/m },
  { type: "test-output", signal: "go-test-result", pattern: /^--- (?:PASS|FAIL|SKIP):[ \t]+\S/m },
  { type: "build-output", signal: "compiler-diagnostic", pattern: /^[^\n]+(?:\(\d+(?:,\d+)?\)|:\d+(?::\d+)?):[ \t]+(?:fatal )?(?:error|warning)(?:[ \t]+[A-Z]+\d+)?:/m },
  { type: "build-output", signal: "compiler-error-code", pattern: /^error(?:\[[A-Z]\d+\]| [A-Z]+\d+):/m },
  { type: "build-output", signal: "build-summary", pattern: /^(?:BUILD (?:FAILED|SUCCESSFUL)\b|Build (?:FAILED|succeeded|failed)\b|(?:ERROR|WARNING) in \S)/m },
  { type: "stack-trace", signal: "traceback-header", pattern: /^Traceback \(most recent call last\):/m },
  { type: "stack-trace", signal: "exception-message", pattern: /^(?:(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*(?:Error|Exception)|Error|Exception)(?: \[[A-Z_\d]+\])?:[ \t]+\S/m },
  { type: "stack-trace", signal: "stack-frame", pattern: /^[ \t]+at[ \t][^\n]*[(:]\d+(?::\d+)?\)?[ \t]*$/m },
  { type: "stack-trace", signal: "dotnet-stack-frame", lineMatches: isDotnetStackFrame },
  { type: "stack-trace", signal: "python-frame", pattern: /^[ \t]+File "[^"\n]+", line \d+(?:, in [^\n]+)?$/m },
  // Browser consoles prefix unhandled errors: `Uncaught TypeError: ...`, `Uncaught (in promise) Error: ...`.
  { type: "stack-trace", signal: "uncaught-exception", pattern: /^Uncaught(?: \(in promise\))?[ \t]+(?:(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*(?:Error|Exception)|Error|Exception|DOMException)(?: \[[A-Z_\d]+\])?:[ \t]+\S/m },
  { type: "log", signal: "log-level", pattern: /^(?:\[(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\]|(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL):?)[ \t]+\S/m },
  { type: "log", signal: "timestamped-log", pattern: /^\[?\d{4}-\d{2}-\d{2}[T ][\d:.]+(?:Z|[+-]\d{2}:\d{2})?\]?[ \t]+(?:\[(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\]|(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)\b)/m },
  { type: "log", signal: "structured-log-level", pattern: /"(?:level|severity|@?l)"[ \t]*:[ \t]*"(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)"/i },
  // Dev servers and bundlers tag every console line with their name.
  { type: "log", signal: "dev-server-log", pattern: /^\[(?:vite|webpack|webpack-dev-server|WDS|HMR|next|nuxt|esbuild|rollup|parcel|turbopack|rspack|metro|expo|astro|remix|storybook)\][ \t]+\S/im },
  // Browser and framework console warnings, such as React's `Warning: Each child in a list ...`.
  { type: "log", signal: "console-warning", pattern: /^Warning:[ \t]+[A-Z]\S*/m },
  { type: "source", signal: "javascript-declaration", pattern: /^(?:export[ \t]+(?:default[ \t]+)?)?(?:(?:async[ \t]+)?function[ \t]+[A-Za-z_$][\w$]*[ \t]*\(|(?:const|let|var)[ \t]+[A-Za-z_$][\w$]*[ \t]*(?::[^=\n]+=|=))/m },
  { type: "source", signal: "type-declaration", pattern: /^(?:export[ \t]+)?(?:interface|type|class|enum)[ \t]+[A-Za-z_$][\w$]*[ \t<={]/m },
  { type: "source", signal: "python-definition", pattern: /^(?:async[ \t]+)?def[ \t]+[A-Za-z_]\w*\(/m },
  { type: "source", signal: "rust-function", pattern: /^(?:pub(?:\([^)\n]*\))?[ \t]+)?(?:async[ \t]+)?fn[ \t]+[A-Za-z_]\w*[ \t]*\(/m },
  { type: "source", signal: "go-function", pattern: /^func[ \t]+(?:\([^\n)]+\)[ \t]+)?[A-Za-z_]\w*[ \t]*\(/m },
  { type: "diff", signal: "git-diff-header", pattern: /^diff --git \S[^\n]* \S[^\n]*$/m },
  { type: "diff", signal: "unified-diff", pattern: /^--- [^\n]+\n\+\+\+ [^\n]+\n@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m },
  { type: "issue", signal: "issue-heading", pattern: /^#{1,6}[ \t]+(?:Steps to reproduce|Expected behavio[u]?r|Actual behavio[u]?r|Bug report|Feature request|Acceptance criteria)\b/im },
  { type: "issue", signal: "issue-field", pattern: /^(?:Steps to reproduce|Expected behavio[u]?r|Actual behavio[u]?r):/im },
  { type: "chat", signal: "chat-role", pattern: /^(?:User|Assistant|Developer|System|Agent):[ \t]+\S/im },
  { type: "chat", signal: "timestamped-chat", pattern: /^\[\d{2}:\d{2}(?::\d{2})?\][ \t][^:\n]+:[ \t]+\S/m },
];

export function classifyArtifact(content: string): ArtifactClassification {
  // Matching views are disposable: source text, offsets, and hashes never use this normalization.
  const view = TextSchema.parse(content)
    .replace(/^\ufeff/, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r\n?/g, "\n");
  const lines = view.split("\n");
  const candidates = KnownArtifactTypeSchema.options.flatMap((type) => {
    const signals = rules.filter((rule) => rule.type === type
      && ("pattern" in rule ? rule.pattern.test(view) : lines.some(rule.lineMatches))).map((rule) => rule.signal);
    return signals.length === 0 ? [] : [{ type, signals }];
  });
  const only = candidates.length === 1 ? candidates[0] : undefined;
  return ArtifactClassificationSchema.parse({
    method: "deterministic-v1",
    status: only ? "recognized" : candidates.length > 1 ? "mixed" : "unknown",
    type: only?.type ?? "unknown",
    candidates,
    reason: only
      ? "One family has structural matches; this is a heuristic label, not a diagnosis."
      : candidates.length > 1
        ? "Multiple artifact families matched. The source remains whole and its type stays unknown."
        : "No supported structural signals matched. The exact source remains available as unknown.",
  });
}
