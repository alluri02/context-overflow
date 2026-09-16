import { Collector, capture, sourceLines, structuralStart } from "./collector.js";
import { extractLine } from "./rules.js";

interface Fence {
  start: number;
  body: number;
  marker: string;
  length: number;
  category: "code" | "diff";
}

interface Hunk {
  start: number;
  end: number;
  oldExpected: number;
  newExpected: number;
  oldSeen: number;
  newSeen: number;
}

export function extractSource(collector: Collector, preserveOutcomeDeclarations = false): void {
  const { content } = collector.index;
  const candidates = collector.source.classification.candidates;
  for (const category of ["code", "diff"] as const) {
    const type = category === "code" ? "source" : "diff";
    if (candidates.some((candidate) => candidate.type === type)) {
      collector.add(0, content.length, category, 0.85,
        `whole-${type}: Conservatively protect the complete source with this structural family, including mixed-source context.`);
    }
  }
  let fence: Fence | undefined;
  let hunk: Hunk | undefined;
  let traceback: number | undefined;
  let pythonContext = false;
  function finishHunk(): void {
    if (hunk === undefined) {
      return;
    }
    collector.add(hunk.start, hunk.end, "diff", 0.95,
      "unified-hunk: Preserve the header, context and changed lines as one exact span.");
    if (!Number.isSafeInteger(hunk.oldExpected) || !Number.isSafeInteger(hunk.newExpected)
      || hunk.oldSeen !== hunk.oldExpected || hunk.newSeen !== hunk.newExpected) {
      collector.warn(hunk.start, hunk.end, "incomplete-diff",
        "Available hunk rows do not match the declared line counts. The available diff is protected, not repaired.");
    }
    hunk = undefined;
  }
  for (const line of sourceLines(content)) {
    const offset = structuralStart(line.text);
    const body = line.text.slice(offset);
    const fenceText = line.start === 0 && line.text.startsWith("\ufeff") ? line.text.slice(1) : line.text;
    const marker = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(fenceText);
    if (marker) {
      const run = marker[1];
      const info = marker[2];
      if (run === undefined || info === undefined) {
        throw new Error("Fence extractor is missing a required capture.");
      }
      if (fence === undefined) {
        fence = {
          start: line.start, body: line.next, marker: run.charAt(0), length: run.length,
          category: /^(?:diff|patch)(?:[ \t]|$)/i.test(info.trim()) ? "diff" : "code",
        };
      } else if (run.charAt(0) === fence.marker && run.length >= fence.length && info.trim().length === 0) {
        if (line.start > fence.body) {
          collector.add(fence.body, line.start, fence.category, 0.9,
            "fenced-content: Preserve the entire original fenced body, including newlines.");
        }
        fence = undefined;
      }
    }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\r\n]*$/d.exec(body);
    if (hunk && hunk.oldSeen === hunk.oldExpected && hunk.newSeen === hunk.newExpected
      && line.text !== "\\ No newline at end of file") {
      finishHunk();
    }
    if (header) {
      finishHunk();
      hunk = {
        start: line.start, end: line.next,
        oldExpected: Number(header[2] ?? "1"), newExpected: Number(header[4] ?? "1"),
        oldSeen: 0, newSeen: 0,
      };
      for (const group of [1, 3]) {
        const [start, end] = capture(header, group);
        collector.add(line.start + offset + start, line.start + offset + end, "line-number", 0.95,
          "hunk-coordinate: Preserve the exact old/new hunk starting line number.");
      }
    } else if (hunk && /^[ +\-]/.test(line.text)) {
      hunk.end = line.next;
      if (line.text.charAt(0) !== "+") {
        hunk.oldSeen += 1;
      }
      if (line.text.charAt(0) !== "-") {
        hunk.newSeen += 1;
      }
    } else if (hunk && line.text === "\\ No newline at end of file") {
      hunk.end = line.next;
    } else {
      finishHunk();
      if (body.startsWith("@@")) {
        collector.add(line.start, line.end, "diff", 0.8,
          "partial-hunk-header: Preserve an incomplete or unsupported hunk header verbatim.");
        collector.warn(line.start, line.end, "incomplete-diff",
          "The hunk header is incomplete or unsupported. No missing coordinates or rows are inferred.");
      }
    }
    if (body === "Traceback (most recent call last):") {
      traceback = line.start;
      collector.add(line.start, line.end, "stack-frame", 0.95,
        "traceback-header: Preserve the trace header as frame context.");
    }
    const signals = extractLine(collector, line, preserveOutcomeDeclarations);
    if (pythonContext && !signals.pythonFrame && /^[ \t]+\S/.test(line.text) && body.length > 0) {
      collector.add(line.start, line.end, "code", 0.85,
        "python-frame-context: Preserve the source line immediately following a Python frame.");
    }
    pythonContext = signals.pythonFrame;
    if (signals.exceptionMessage) {
      traceback = undefined;
    }
  }
  finishHunk();
  if (fence) {
    if (content.length > fence.body) {
      collector.add(fence.body, content.length, fence.category, 0.85,
        "unterminated-fenced-content: Preserve all available fenced content through the end of the source.");
    }
    collector.warn(fence.start, content.length, "unterminated-code-fence",
      "The code fence is not closed. Available content is protected, but its intended end is unknown.");
  }
  if (traceback !== undefined) {
    collector.warn(traceback, content.length, "truncated-stack-trace",
      "A Python traceback has no recognized terminal exception message. The trace may be incomplete or unfamiliar.");
  }
}
