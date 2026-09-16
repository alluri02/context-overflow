import type { EvidenceCategory } from "@context-overflow/core";
import { Collector, capture, structuralStart } from "./collector.js";
import type { Line } from "./collector.js";

interface CaptureRule {
  pattern: RegExp;
  group: number;
  category: EvidenceCategory;
  confidence: number;
  reason: string;
}

// Fixed prefixes or disjoint token runs keep failed matches linear in the source size.
const captureRules: readonly CaptureRule[] = [
  {
    pattern: /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?/dg,
    group: 0, category: "timestamp", confidence: 0.9,
    reason: "iso-timestamp: Preserve the recorded date/time and offset without reinterpretation.",
  },
  {
    pattern: /\[(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\]/dg,
    group: 1, category: "timestamp", confidence: 0.85,
    reason: "bracket-clock: Preserve a transcript/log clock value without inventing a date.",
  },
  {
    pattern: /\b(?:request[-_]?id|trace[-_]?id|span[-_]?id|correlation[-_]?id|build[-_]?id|run[-_]?id|commit|error[-_]?code)[ \t]*[:=][ \t]*["']?([A-Za-z0-9][A-Za-z0-9._:-]*)/dgi,
    group: 1, category: "identifier", confidence: 0.9,
    reason: "labeled-id: Preserve the exact explicitly labeled diagnostic identifier.",
  },
  {
    pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/dgi,
    group: 0, category: "identifier", confidence: 0.9,
    reason: "uuid: Preserve a UUID-shaped identifier; equal values do not merge occurrences.",
  },
  {
    pattern: /\b(?:[0-9a-f]{64}|[0-9a-f]{40})\b/dgi,
    group: 0, category: "identifier", confidence: 0.85,
    reason: "hex-revision: Preserve a full hash/revision-shaped identifier.",
  },
  {
    pattern: /\bv?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\b/dg,
    group: 0, category: "version", confidence: 0.9,
    reason: "semver: Preserve the version, prerelease and build spelling.",
  },
  {
    pattern: /\b(?:version|node|npm|python|dotnet|go|rustc)(?:[ \t]*[:=][ \t]*|[ \t]+)(v?\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/dgi,
    group: 1, category: "version", confidence: 0.85,
    reason: "labeled-version: Preserve the explicitly labeled runtime/package version.",
  },
  {
    pattern: /\b(?:line|column)[ \t]+(\d+)\b/dgi,
    group: 1, category: "line-number", confidence: 0.9,
    reason: "labeled-coordinate: Preserve the explicit line or column coordinate.",
  },
];

const knownCommand = /^(?:npm|npx|pnpm|yarn|node|python\d*|pytest|dotnet|cargo|go|git|make|cmake|bash|sh|pwsh|powershell|curl|kubectl)(?:[ \t]|$)/i;

function addCapture(collector: Collector, base: number, match: RegExpMatchArray, group: number, category: EvidenceCategory, confidence: number, reason: string): void {
  const [start, end] = capture(match, group);
  collector.add(base + start, base + end, category, confidence, reason);
}

function isPath(text: string): boolean {
  if (text.length < 2 || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text) || /^[\\/]+$/.test(text)) {
    return false;
  }
  return text.includes("/") || text.includes("\\")
    || /\.(?:[cm]?[jt]sx?|pyi?|go|rs|cs|c|cc|cpp|cxx|h|hpp|java|kt|rb|php|sh|ps1|json|ya?ml|toml|xml|ini|config|log|txt|md|sql|vue|svelte|html|css|lock|so|dll|exe)$/i.test(text);
}

function trailingCoordinates(collector: Collector, line: Line, end: number): void {
  const match = /^(?::(\d+)(?::(\d+))?|\((\d+)(?:,(\d+))?\))/.exec(line.text.slice(end));
  if (match === null) {
    return;
  }
  const location = match[0];
  for (const number of location.matchAll(/\d+/dg)) {
    addCapture(collector, line.start + end, number, 0, "line-number", 0.95,
      "path-coordinate: Preserve the source locator's line/column spelling.");
  }
}

function extractPaths(collector: Collector, line: Line): void {
  const quoted: [number, number][] = [];
  for (const match of line.text.matchAll(/(["'])([^"'\r\n]+)\1/dg)) {
    const [start, end] = capture(match, 2);
    const value = line.text.slice(start, end);
    if (isPath(value)) {
      quoted.push([start, end]);
      collector.add(line.start + start, line.start + end, "path", 0.9,
        "quoted-path: Preserve the entire quoted path, including spaces and separators.");
      trailingCoordinates(collector, line, end + 1);
    }
  }
  let quotedPosition = 0;
  for (const match of line.text.matchAll(/\u001b\[[0-?]*[ -/]*[@-~]|([^\s"'`<>(){},;[\]\u001b]+)/dg)) {
    if (match[1] === undefined) {
      continue;
    }
    let [start, end] = capture(match, 1);
    while (quoted[quotedPosition] && (quoted[quotedPosition]?.[1] ?? 0) <= start) {
      quotedPosition += 1;
    }
    const enclosing = quoted[quotedPosition];
    if (enclosing && start >= enclosing[0] && end <= enclosing[1]) {
      continue;
    }
    let value = line.text.slice(start, end);
    const assignment = value.indexOf("=");
    if (assignment >= 0) {
      start += assignment + 1;
      value = line.text.slice(start, end);
    }
    const label = /^(?:path|file):/i.exec(value);
    if (label) {
      start += label[0].length;
      value = line.text.slice(start, end);
    }
    const testSelector = value.indexOf("::");
    if (testSelector >= 0) {
      end = start + testSelector;
    }
    while (end > start && /[.:!?]/.test(line.text.charAt(end - 1))) {
      end -= 1;
    }
    value = line.text.slice(start, end);
    const location = /:(?:\d+(?::\d+)?|line)$/.exec(value);
    if (location) {
      end = start + location.index;
    }
    value = line.text.slice(start, end);
    if (isPath(value)) {
      collector.add(line.start + start, line.start + end, "path", 0.85,
        "path-token: Preserve a local path or recognized source/configuration filename.");
      trailingCoordinates(collector, line, end);
    }
  }
}

export interface LineSignals {
  exceptionMessage: boolean;
  pythonFrame: boolean;
}

export function extractLine(collector: Collector, line: Line, preserveOutcomeDeclarations = false): LineSignals {
  const offset = structuralStart(line.text);
  const body = line.text.slice(offset);
  const base = line.start + offset;
  // This view only decides whether to protect a whole raw line. Its offsets never
  // identify evidence; captures and emitted ranges still use the original text.
  const diagnostic = body.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
  let exceptionMessage = false;
  if (preserveOutcomeDeclarations
    && (/^[ \t]*(?:(?:INFO|\[INFO\])[: \t]+)?(?:overall result:[ \t]*(?:passed|failed|success|failure)|exit (?:code|status):[ \t]*-?\d{1,10})[ \t]*$/i.test(line.text)
      || /^\s*(?:run[_ -]?id\s*[:=]\s*[A-Za-z0-9][A-Za-z0-9._:-]*|CI\s+run\s+[A-Za-z0-9][A-Za-z0-9._:-]*)\s*$/i.test(line.text))) {
    collector.add(line.start, line.end, "identifier", 0.98,
      "outcome-declaration: Preserve the complete explicit outcome declaration before reversible Noise reduction.");
  }
  let levelError = /(?:^|[\s[(+\-])(?:error|fatal)(?=$|[\s:\]])|(?:^|[\s:])error(?:\[[A-Z]\d+\]|[ \t]+[A-Z]+\d+):|^(?:panic:|thread '[^'\r\n]+' panicked at|assertion failed:|Program received signal SIG[A-Z]+,|Assertion `[^`\r\n]+' failed\.)|^E[ \t]{2,}\S/i.test(diagnostic);
  // Consume whole word tokens before testing suffixes, rather than retrying a greedy
  // "*Error" pattern at every character of a long, almost-matching identifier.
  for (const match of line.text.matchAll(/\u001b\[[0-?]*[ -/]*[@-~]|([A-Za-z_$][A-Za-z0-9_.$]*)/dg)) {
    const word = match[1];
    if (word === undefined) {
      continue;
    }
    if (word.endsWith("Error") || word.endsWith("Exception")) {
      addCapture(collector, line.start, match, 1, "exception-type", 0.95,
        "exception-name: Preserve the exact qualified exception/error type.");
      const [, end] = capture(match, 1);
      let suffix = end + structuralStart(line.text.slice(end));
      const code = /^\[[A-Z_\d]+\]/.exec(line.text.slice(suffix));
      if (code) {
        suffix += code[0].length;
        suffix += structuralStart(line.text.slice(suffix));
      }
      if (line.text.charAt(suffix) === ":") {
        exceptionMessage = true;
        levelError = true;
      }
    }
    if (/^(?:(?:TS|CS|MSB|NETSDK|E)\d+|ERR_[A-Z_\d]+)$/.test(word)) {
      addCapture(collector, line.start, match, 1, "identifier", 0.9,
        "diagnostic-code: Preserve the compiler/runtime diagnostic code.");
    }
  }
  const assertionDetail = /^(?:Expected|Received|Actual|Got|Want):(?:[ \t]|$)/i.test(diagnostic)
    || /^(?:expected|want|assert(?:ion)?)[\s:=]+.+?(?:[,;]\s*(?:actual|got|received)[\s:=]+.+)$/i.test(diagnostic);
  const vitestFailureSummary = /^(?:Test Files|Tests)[ \t]+\d+[ \t]+failed(?:[ \t|]|$)/.test(diagnostic);
  if (levelError || assertionDetail || vitestFailureSummary) {
    collector.add(line.start, line.end, "error-message", 0.95,
      vitestFailureSummary
        ? "test-failure-summary: Preserve the exact Vitest failed-file/test count summary."
        : assertionDetail
        ? "test-assertion-detail: Preserve the exact expected/received assertion line and its original spacing."
        : "error-line: Preserve the entire original diagnostic line, including its prefix and spacing.");
  }
  if (/^(?:not ok(?:[ \t]+\d+)?(?:[ \t-]|$)|FAIL(?:ED|URE)?(?:[ \t:]|$)|Failed[ \t]+\S|--- FAIL:|\u00d7[ \t]+|\u2717[ \t]+)/.test(diagnostic)) {
    collector.add(line.start, line.end, "failing-test", 0.98,
      "failed-test-line: Preserve the exact failing TAP/pytest/Jest/.NET/Go test entry.");
  }
  const pythonFrame = /^File "[^"\r\n]+", line \d+(?:, in [^\r\n]+)?$/.test(diagnostic);
  if (/^at[ \t]+\S/.test(diagnostic) || pythonFrame
    || /^#\d+[ \t]+0x[0-9a-f]+[ \t]+in\b/i.test(diagnostic)
    || /^\S+\.(?:go|rs):\d+(?::\d+)?(?:[ \t]+\+0x[0-9a-f]+)?$/i.test(diagnostic.trim())
    || /^(?:[A-Za-z]:\\|\/|\.\.?\/)\S+:\d+(?:[ \t]+\+0x[0-9a-f]+)?$/i.test(diagnostic)) {
    collector.add(line.start, line.end, "stack-frame", 0.95,
      "stack-frame-line: Preserve the complete available frame, including indentation and locator.");
    const tail = diagnostic.trimEnd();
    let parentheses = 0;
    for (const character of tail) {
      if (character === "(") {
        parentheses += 1;
      } else if (character === ")") {
        parentheses -= 1;
      }
    }
    if (/^at[ \t]/.test(diagnostic) && (parentheses !== 0
      || (!tail.endsWith(")") && !/:\d+(?::\d+)?$|:line[ \t]+\d+$/.test(tail)))) {
      collector.warn(line.start, line.end, "truncated-stack-trace",
        "This frame appears incomplete. Its available text is protected; missing frame text is not reconstructed.");
    }
  }
  const explicitTruncation = /^(?:\[(?:output|trace|stack(?: trace)?) truncated\]|(?:output|trace|stack trace)(?: was)? truncated[.!]?)$/i.test(diagnostic);
  if (explicitTruncation || /^(?:\.{3}(?:[ \t]+[^\r\n]*)?|\[(?:stack )?truncated\])$/i.test(diagnostic)) {
    collector.add(line.start, line.end, "stack-frame", 0.8,
      explicitTruncation
        ? "capture-truncation: Preserve the explicit diagnostic capture truncation marker."
        : "trace-elision: Preserve the explicit stack elision/truncation marker.");
    collector.warn(line.start, line.end, "truncated-stack-trace",
      "The source contains an explicit trace elision/truncation marker; omitted frames are unavailable.");
  }
  for (const rule of captureRules) {
    for (const match of line.text.matchAll(rule.pattern)) {
      addCapture(collector, line.start, match, rule.group, rule.category, rule.confidence, rule.reason);
    }
  }
  extractPaths(collector, line);
  const command = /^(?:[$>][ \t]+|(?:Command|Run):[ \t]*|PS[ \t]+[^>\r\n]*>[ \t]*)(\S[^\r\n]*)$/di.exec(body);
  if (command) {
    addCapture(collector, base, command, 1, "command", 0.95,
      "explicit-command: Preserve the exact command text; extraction never executes it.");
  } else if (knownCommand.test(body)) {
    collector.add(base, line.end, "command", 0.85,
      "tool-command: Preserve a command beginning with a recognized developer tool.");
  }
  if (!/^[`~]{3}/.test(body)) {
    for (const match of line.text.matchAll(/`([^`\r\n]+)`/dg)) {
      addCapture(collector, line.start, match, 1, "code", 0.8,
        "inline-code: Preserve the original single-backtick content without interpreting it.");
      const [start, end] = capture(match, 1);
      if (knownCommand.test(line.text.slice(start, end))) {
        collector.add(line.start + start, line.start + end, "command", 0.9,
          "inline-command: Preserve a developer command embedded in inline code; do not execute it.");
      }
    }
  }
  return { exceptionMessage, pythonFrame };
}
