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
});