import assert from "node:assert/strict";
import test from "node:test";
import { parseDiagnosticFacts } from "@context-overflow/evidence";
import { extractEvidence } from "@context-overflow/evidence";
import { intakeOf } from "./evidence-helpers.ts";

test("diagnostic facts group distinct Vitest failures while retaining exact evidence IDs", () => {
  const content = [
    "FAIL tests/auth.test.ts > rejects stale token",
    "AssertionError [ERR_AUTH_STALE]: expected valid-token to be actual-token",
    "Expected: valid-token",
    "Received: actual-token",
    "    at tests/auth.test.ts:12:3",
    "FAIL tests/auth.test.ts > rejects expired token",
    "Error: expired",
    "    at tests/auth.test.ts:20:3",
  ].join("\n");
  const facts = parseDiagnosticFacts(extractEvidence(intakeOf([{ id: "vitest", content }])));
  assert.equal(facts.target, "vitest");
  assert.equal(facts.failures.length, 2);
  assert.equal(facts.parsedFailureCount, 2);
  assert.equal(facts.failures[0]?.assertions[0]?.expected, "valid-token");
  assert.ok(facts.failures.every((failure) => failure.evidenceIds.length > 0));
});

test("diagnostic facts remain incomplete when the capture says frames were truncated", () => {
  const content = "TypeError: synthetic\n    at run (/src/app.ts:4:2)\n... 12 more frames\n";
  const facts = parseDiagnosticFacts(extractEvidence(intakeOf([{ id: "trace", content }])));
  assert.equal(facts.complete, false);
  assert.equal(facts.failures.length, 1);
});

test("diagnostic facts preserve family assertions, frames, and nested JVM causes", () => {
  const cases = [
    { target: "go", content: "--- FAIL: TestValue\nwant: 4; got: 5\n/app/value.go:12 +0x2f\n" },
    { target: "rust", content: "thread 'main' panicked at 'bad value', src/main.rs:9:2\n" },
    { target: "jvm", content: "Exception in thread \"main\" java.lang.IllegalStateException: outer\nCaused by: java.io.IOException: inner\n    at app.Main.run(Main.java:7)\n" },
    { target: "dotnet", content: "System.InvalidOperationException: invalid\n   at App.Program.Run() in C:\\src\\Program.cs:line 14\n" },
    { target: "cpp-gdb", content: "Program received signal SIGSEGV, Segmentation fault.\n#0  0x0001 in run at app.cpp:18\n" },
  ] as const;
  for (const item of cases) {
    const facts = parseDiagnosticFacts(extractEvidence(intakeOf([{ id: item.target, content: item.content }])));
    assert.equal(facts.target, item.target);
    assert.equal(facts.failures.length, 1);
  }
  const go = parseDiagnosticFacts(extractEvidence(intakeOf([{ id: "go", content: cases[0].content }])));
  assert.deepEqual(go.failures[0]?.assertions, [{ expected: "4", actual: "5" }]);
  assert.equal(go.failures[0]?.frames.length, 1);
  const jvm = parseDiagnosticFacts(extractEvidence(intakeOf([{ id: "jvm", content: cases[2].content }])));
  assert.deepEqual(jvm.failures[0]?.nestedCauses, [{ type: "java.io.IOException", message: "inner" }]);
  assert.deepEqual(jvm.failures[0]?.causalSignals.map(({ kind }) => kind), ["nested-cause"]);
});

test("one assertion with expected and received is one failure group", () => {
  const content = [
    "AssertionError: values differ",
    "Expected: valid-token",
    "Received: actual-token",
    "    at tests/auth.test.ts:12:3",
  ].join("\n");
  const facts = parseDiagnosticFacts(extractEvidence(intakeOf([{ id: "assertion", content }])));
  assert.equal(facts.failures.length, 1);
  assert.deepEqual(facts.failures[0]?.assertions, [{ expected: "valid-token", actual: "actual-token" }]);
  assert.equal(facts.failures[0]?.frames.length, 1);
  assert.deepEqual(facts.failures[0]?.causalSignals.map(({ kind }) => kind), ["assertion-symptom"]);
});

test("a console summary line and its expanded stack are one failure", () => {
  const content = [
    "[vite] connected.",
    "Uncaught TypeError: Cannot read properties of undefined (reading 'items')",
    "",
    "Expanded:",
    "Uncaught TypeError: Cannot read properties of undefined (reading 'items')",
    "    at OrderTable (src/components/OrderTable.jsx:22:9)",
    "    at renderWithHooks (node_modules/react-dom/cjs/react-dom.development.js:16305:18)",
    "The above error occurred in the <OrderTable> component:",
    "    at OrderTable (src/components/OrderTable.jsx:5:3)",
    "    at Dashboard (src/Dashboard.jsx:11:7)",
  ].join("\n");
  const facts = parseDiagnosticFacts(extractEvidence(intakeOf([{ id: "console", content }])));
  assert.equal(facts.failures.length, 1);
  assert.equal(facts.failures[0]?.frames.length, 4);
  assert.deepEqual(facts.failures[0]?.exceptionTypes, ["TypeError"]);
});

test("distinct errors without frames stay separate failures", () => {
  const content = [
    "Error: connection refused to db:5432",
    "Error: cache warmup timed out after 30s",
  ].join("\n");
  const facts = parseDiagnosticFacts(extractEvidence(intakeOf([{ id: "log", content }])));
  assert.equal(facts.failures.length, 2);
});

test("diagnostic groups remain source-local with deterministic IDs", () => {
  const first = "Error: first\n    at first.ts:4:1\n";
  const second = "Error: second\n    at second.ts:8:1\n";
  const facts = parseDiagnosticFacts(extractEvidence(intakeOf([
    { id: "first", content: first },
    { id: "second", content: second },
  ])));
  assert.deepEqual(facts.failures.map(({ id, sourceId }) => ({ id, sourceId })), [
    { id: "failure:1", sourceId: "first" },
    { id: "failure:2", sourceId: "second" },
  ]);
  assert.ok(facts.failures.every((failure) => failure.evidenceIds.every((id) => id.includes(`:${failure.sourceId}:`))));
});

test("two root failures in one source remain independently identifiable", () => {
  const content = "Error: first\n    at first.ts:4:1\nError: second\n    at second.ts:8:1\n";
  const facts = parseDiagnosticFacts(extractEvidence(intakeOf([{ id: "one-source", content }])));
  assert.equal(facts.failures.length, 2);
  assert.deepEqual(facts.failures.map(({ messages }) => messages), [["Error: first"], ["Error: second"]]);
});

test("count units remain explicit and incompatible aggregate units stay unknown", () => {
  const facts = parseDiagnosticFacts(extractEvidence(intakeOf([
    { id: "failures", content: "Tests 2 failed\nError: first\n" },
    { id: "files", content: "Test Files 1 failed\nError: second\n" },
  ])));
  assert.equal(facts.reportedFailureCount.known, false);
  assert.equal(facts.reportedFailureCount.value, null);
  assert.equal(facts.reportedFailureCount.unit, "unknown");
});

test("unsupported input does not fabricate diagnostic support or counts", () => {
  const facts = parseDiagnosticFacts(extractEvidence(intakeOf([{ id: "plain", content: "ordinary notes only" }])));
  assert.equal(facts.target, "unsupported");
  assert.equal(facts.supported, false);
  assert.equal(facts.reportedFailureCount.known, false);
  assert.equal(facts.reportedFailureCount.unit, "unknown");
  assert.equal(facts.failures.length, 0);
});
