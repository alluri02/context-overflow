export const FIXTURE_VERSION = "synthetic-diagnostics-v1";

export interface SyntheticFixture {
  readonly id: string;
  readonly family: "unit" | "integration" | "runtime" | "build" | "service" | "issue-code" | "guard";
  readonly question: string;
  readonly sources: readonly { readonly id: string; readonly text: string }[];
  readonly minimumReduction: number | null;
  readonly fault: "tampered-package" | null;
}

const task = "Diagnose the cause supported by these synthetic diagnostics. Do not infer an unobserved cause.";
const fixtures: SyntheticFixture[] = [
  {
    id: "unit-mismatch", family: "unit", question: task, minimumReduction: 0.4, fault: null,
    sources: [{
      id: "tests",
      text: "TAP version 13\n"
        + Array.from({ length: 100 }, (_, i) => `ok ${i + 1} - routine invoice check ${i + 1}\n`).join("")
        + "not ok 101 - delimiter mismatch: expected '.'; actual ','\n",
    }],
  },
  {
    id: "integration-refused", family: "integration", question: task, minimumReduction: 0.4, fault: null,
    sources: [{
      id: "integration",
      text: "TAP version 13\r\n"
        + Array.from({ length: 100 }, (_, i) => `ok ${i + 1} - isolated contract check ${i + 1}\r\n`).join("")
        + "not ok 101 - inventory connection: connect ECONNREFUSED 127.0.0.1:4545\r\n",
    }],
  },
  {
    id: "runtime-uninitialized", family: "runtime", question: task, minimumReduction: 0.4, fault: null,
    sources: [{
      id: "runtime",
      text: "\uFEFF" + ("TypeError: Cannot read properties of undefined (reading 'region')\r\n"
        + "    at start (C:\\synthetic\\worker.ts:12:8)\r\n").repeat(60),
    }],
  },
  {
    id: "build-module", family: "build", question: task, minimumReduction: null, fault: null,
    sources: [{
      id: "build",
      text: "Command: npm run build\npackages/app.ts(7,18): error TS2307: Cannot find module './settings.js'.\nBuild failed.\n",
    }],
  },
  {
    id: "service-config", family: "service", question: task, minimumReduction: 0.4, fault: null,
    sources: [{
      id: "service",
      text: "\uFEFFINFO service boot \u03bb e\u0301\r\n" + "INFO health check ready\r\n".repeat(160)
        + "ERROR startup: required environment variable CACHE_MODE is not set\r\n",
    }],
  },
  {
    id: "issue-code-return", family: "issue-code", question: task, minimumReduction: null, fault: null,
    sources: [
      {
        id: "issue",
        text: "## Bug report\nSteps to reproduce: call `queue([\"a\", \"b\"])`.\n"
          + "Expected behavior: both items are queued.\nActual behavior: only the first item is queued.\n",
      },
      {
        id: "code",
        text: "export function queue(items: string[]) {\n  const sent: string[] = [];\n  for (const item of items) {\n"
          + "    sent.push(item);\n    return sent;\n  }\n  return sent;\n}\n",
      },
    ],
  },
  {
    id: "missing-evidence", family: "guard", question: task, minimumReduction: null, fault: null,
    sources: [{ id: "note", text: "The request failed, but no diagnostic output was captured.\n" }],
  },
  {
    id: "conflicting-outcomes", family: "guard", question: task, minimumReduction: null, fault: null,
    sources: [{ id: "logs", text: "INFO overall result: passed\nINFO overall result: failed\nERROR run boundary is absent\n" }],
  },
  {
    id: "truncated-trace", family: "guard", question: task, minimumReduction: null, fault: null,
    sources: [{ id: "trace", text: "TypeError: missing settings\n    at start (C:\\synthetic\\worker.ts:\n" }],
  },
  {
    id: "tampered-package", family: "guard", question: task, minimumReduction: null, fault: "tampered-package",
    sources: [{ id: "service", text: "ERROR startup: required environment variable CACHE_MODE is not set\n" }],
  },
];

for (const fixture of fixtures) {
  for (const source of fixture.sources) Object.freeze(source);
  Object.freeze(fixture.sources);
  Object.freeze(fixture);
}
Object.freeze(fixtures);

// Only these immutable, authored synthetic inputs can cross the evaluation boundary.
export function bundledFixtures(): readonly SyntheticFixture[] {
  return fixtures;
}
