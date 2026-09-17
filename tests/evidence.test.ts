import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  EvidenceCategorySchema,
  EvidenceLedgerSchema,
  IntentSchema,
  validateEvidenceSpan,
} from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";
import { assertOracle, assertOriginalProvenance, intakeOf } from "./evidence-helpers.ts";
import type { ExtractionFixture } from "./evidence-helpers.ts";

test("authored extraction oracles cover all twelve categories and eight artifact families with exact recall", async () => {
  const fixtures: ExtractionFixture[] = JSON.parse(await readFile(new URL("../fixtures/evidence/cases.json", import.meta.url), "utf8"));
  assert.equal(new Set(fixtures.map((fixture) => fixture.type).filter((type) => type !== "unknown")).size, 8);
  assert.deepEqual(new Set(fixtures.flatMap((fixture) => fixture.expected.map((span) => span.category))), new Set(EvidenceCategorySchema.options));
  for (const fixture of fixtures) {
    const intake = intakeOf([fixture]);
    assert.equal(intake.sources[0]?.artifact.type, fixture.type, fixture.id);
    const result = extractEvidence(intake);
    assertOracle(fixture.content, result.evidence, fixture.expected);
    assert.deepEqual(result.warnings.map((warning) => warning.code), fixture.warnings ?? [], fixture.id);
    assert.deepEqual(extractEvidence(intake), result);
    assert.deepEqual(EvidenceLedgerSchema.parse(JSON.parse(JSON.stringify(result))), result);
    const source = intake.sources[0]?.artifact;
    assert.ok(source);
    for (const span of result.evidence) {
      assert.deepEqual(validateEvidenceSpan(source, span), span);
    }
  }
});

test("repeated identical and adversarial near-duplicate errors retain every occurrence independently of content hashes", () => {
  const content = "Error: value=1\nError: value=1\nError: value=l\nError: value=I\nError: value=1 \n";
  const result = extractEvidence(intakeOf([{ id: "first", content }, { id: "second", content }]));
  const errors = result.evidence.filter((span) => span.category === "error-message");
  assert.equal(errors.length, 10);
  assert.equal(new Set(errors.map((span) => span.id)).size, 10);
  assert.equal(new Set(errors.map((span) => span.hash)).size, 4);
  assert.equal(errors[0]?.hash, errors[1]?.hash);
  assert.notDeepEqual(errors[0]?.range, errors[1]?.range);
  assert.equal(errors[0]?.hash, errors[5]?.hash);
  assert.notEqual(errors[0]?.artifactId, errors[5]?.artifactId);
  assert.equal(result.intake.sources[0]?.artifact.hash, result.intake.sources[1]?.artifact.hash);
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("nested and same-range categories survive; repeated rules combine reasons only for the identical occurrence", () => {
  const content = "User: `npm test` failed with TypeError: synthetic; version=1.2.3\n";
  const result = extractEvidence(intakeOf([{ id: "overlap", content }]));
  const code = result.evidence.find((span) => span.category === "code");
  const command = result.evidence.find((span) => span.category === "command");
  const error = result.evidence.find((span) => span.category === "error-message");
  const exception = result.evidence.find((span) => span.category === "exception-type");
  const versions = result.evidence.filter((span) => span.category === "version");
  assert.ok(code && command && error && exception);
  assert.deepEqual(code.range, command.range);
  assert.equal(code.hash, command.hash);
  assert.notEqual(code.id, command.id);
  assert.ok(error.range.utf16.start <= exception.range.utf16.start && error.range.utf16.end >= exception.range.utf16.end);
  assert.equal(versions.length, 1);
  assert.match(versions[0]?.protectionReason ?? "", /labeled-version:.*semver:/);
  assert.equal(versions[0]?.confidence, 0.9);
});

test("all intent priorities are separate from exact evidence, identity, confidence, membership and source ordering", () => {
  const inputs = [
    { id: "z-source", content: "TypeError: synthetic\n    at run (/src/a.ts:7:3)\n" },
    { id: "a-source", content: "export const synthetic = true;\n" },
  ];
  const baseline = extractEvidence(intakeOf(inputs));
  for (const intent of IntentSchema.options) {
    const result = extractEvidence(intakeOf(inputs, intent));
    assert.deepEqual(result.evidence, baseline.evidence);
    assert.deepEqual(result.warnings, baseline.warnings);
    assert.deepEqual(result.intake.sources, baseline.intake.sources);
    assert.deepEqual(result.ranking.map((entry) => entry.evidenceId), baseline.evidence.map((span) => span.id));
    assert.notDeepEqual(result.ranking, baseline.ranking);
    assert.ok(result.ranking.every((entry) => entry.priority >= 0 && entry.priority <= 100));
  }
  assert.equal(baseline.evidence[0]?.artifactId, "z-source");
  assert.equal(baseline.evidence.at(-1)?.artifactId, "a-source");
});

test("BOM, ANSI, NUL, CRLF, lone CR, LF and non-normalized Unicode keep exact byte and character provenance", () => {
  const first = "\ufeff\u001b[31mTypeError: \u{1f600}\u00e9e\u0301\0\u001b[0m";
  const frame = "  \u001b[31mat run (C:\\\u6e90\\a.ts:12:3)\u001b[0m";
  const content = `${first}\r\n${frame}\rERROR \u00e9\nERROR e\u0301`;
  const result = extractEvidence(intakeOf([{ id: "unicode", content }]));
  assert.equal(result.intake.sources[0]?.artifact.content, content);
  assert.equal(result.evidence.filter((span) => span.category === "error-message")[0]?.content, first);
  assert.equal(result.evidence.find((span) => span.category === "exception-type")?.content, "TypeError");
  assert.equal(result.evidence.find((span) => span.category === "stack-frame")?.content, frame);
  assert.equal(result.evidence.find((span) => span.category === "path")?.content, "C:\\\u6e90\\a.ts");
  assert.equal(result.warnings.filter((warning) => warning.code === "truncated-stack-trace").length, 0);
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
  const errors = result.evidence.filter((span) => span.category === "error-message");
  assert.notEqual(errors[1]?.hash, errors[2]?.hash);
});

test("runner failures, compiler/runtime IDs, qualified exceptions and Windows/Unix locators are retained", () => {
  const content = [
    "FAILED tests/test_demo.py::test_case - synthetic",
    "FAIL src/demo.test.ts",
    "Failed Synthetic.Case [1 ms]",
    "--- FAIL: TestSynthetic (0.01s)",
    "\u00d7 synthetic assertion",
    "\u2717 another assertion",
    "error[E0308]: synthetic mismatch",
    "error CS1002: synthetic semicolon",
    "Caused by: java.lang.IllegalStateException: synthetic",
    "System.InvalidOperationException: synthetic",
    "   at Demo.Run() in C:\\work\\demo.cs:line 7",
    "  File \"folder with spaces/demo.py\", line 9, in run",
    "    raise ValueError(\"synthetic\")",
    "ValueError: synthetic",
    "\t/srv/demo.go:42 +0x39",
  ].join("\n");
  const result = extractEvidence(intakeOf([{ id: "formats", content }]));
  assert.equal(result.evidence.filter((span) => span.category === "failing-test").length, 6);
  for (const value of ["E0308", "CS1002"]) {
    assert.ok(result.evidence.some((span) => span.category === "identifier" && span.content === value));
  }
  for (const value of ["java.lang.IllegalStateException", "System.InvalidOperationException", "ValueError"]) {
    assert.ok(result.evidence.some((span) => span.category === "exception-type" && span.content === value));
  }
  for (const value of ["tests/test_demo.py", "src/demo.test.ts", "C:\\work\\demo.cs", "folder with spaces/demo.py", "/srv/demo.go"]) {
    assert.ok(result.evidence.some((span) => span.category === "path" && span.content === value), value);
  }
  for (const value of ["7", "9", "42"]) {
    assert.ok(result.evidence.some((span) => span.category === "line-number" && span.content === value), value);
  }
  assert.ok(result.evidence.some((span) => span.category === "code" && span.content === "    raise ValueError(\"synthetic\")"));
  assert.equal(result.evidence.filter((span) => span.category === "stack-frame").length, 3);
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("Vitest assertion details remain protected as exact diagnostic evidence", () => {
  const content = [
    "FAIL tests/auth.test.ts > authentication > rejects stale token",
    "AssertionError [ERR_AUTH_STALE]: expected actual-token to be valid-token",
    "Expected: valid-token",
    "Received: actual-token",
    "    at tests/auth.test.ts:12:3",
  ].join("\n");
  const result = extractEvidence(intakeOf([{ id: "vitest", content }]));
  assert.deepEqual(result.evidence.filter((span) => span.category === "error-message").map((span) => span.content), [
    "AssertionError [ERR_AUTH_STALE]: expected actual-token to be valid-token",
    "Expected: valid-token",
    "Received: actual-token",
  ]);
  assert.ok(result.evidence.some((span) => span.category === "failing-test"
    && span.content === "FAIL tests/auth.test.ts > authentication > rejects stale token"));
  assert.ok(result.evidence.some((span) => span.category === "exception-type" && span.content === "AssertionError"));
  assert.ok(result.evidence.some((span) => span.category === "identifier" && span.content === "ERR_AUTH_STALE"));
  assert.ok(result.evidence.some((span) => span.category === "stack-frame"
    && span.content === "    at tests/auth.test.ts:12:3"));
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("Vitest failure summaries remain protected as diagnostic evidence", () => {
  const content = [
    "Test Files  2 failed | 0 passed | 2 total",
    "Tests  2 failed | 0 passed | 2 total",
    "Duration  1.23s (transform 100ms, setup 50ms)",
  ].join("\n");
  const result = extractEvidence(intakeOf([{ id: "vitest-summary", content }]));
  assert.deepEqual(result.evidence.filter((span) => span.category === "error-message").map((span) => span.content), [
    "Test Files  2 failed | 0 passed | 2 total",
    "Tests  2 failed | 0 passed | 2 total",
  ]);
  assert.ok(!result.evidence.some((span) => span.content === "Duration  1.23s (transform 100ms, setup 50ms)"));
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("Rust panic headers remain protected as diagnostic evidence", () => {
  const content = "thread 'worker' panicked at src/lib.rs:17:5:\nassertion failed: left == right";
  const result = extractEvidence(intakeOf([{ id: "rust-panic", content }]));
  assert.ok(result.evidence.some((span) => span.category === "error-message"
    && span.content === "thread 'worker' panicked at src/lib.rs:17:5:"));
  assert.ok(result.evidence.some((span) => span.category === "path" && span.content === "src/lib.rs"));
  assert.ok(result.evidence.some((span) => span.category === "line-number" && span.content === "17"));
  assert.ok(result.evidence.some((span) => span.category === "error-message"
    && span.content === "assertion failed: left == right"));
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("JVM and .NET exception families retain exact messages, codes, paths and frames", () => {
  const content = [
    "Exception in thread \"main\" java.lang.IllegalStateException: cache is closed",
    "\tat app.Cache.read(Cache.java:42)",
    "System.InvalidOperationException: request is already completed",
    "   at Demo.Request.Send() in C:\\work\\Demo.cs:line 7",
  ].join("\n");
  const result = extractEvidence(intakeOf([{ id: "managed-families", content }]));
  for (const value of ["java.lang.IllegalStateException", "System.InvalidOperationException"]) {
    assert.ok(result.evidence.some((span) => span.category === "exception-type" && span.content === value), value);
  }
  for (const value of ["Cache.java", "C:\\work\\Demo.cs"]) {
    assert.ok(result.evidence.some((span) => span.category === "path" && span.content === value), value);
  }
  for (const value of ["42", "7"]) {
    assert.ok(result.evidence.some((span) => span.category === "line-number" && span.content === value), value);
  }
  assert.equal(result.evidence.filter((span) => span.category === "stack-frame").length, 2);
  assert.equal(result.evidence.filter((span) => span.category === "error-message").length, 2);
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("C++ assertion failures remain protected as diagnostic evidence", () => {
  const content = [
    "Program received signal SIGABRT, Aborted.",
    "Assertion `size > 0' failed.",
    "#0  0x00007ffff7a334e5 in raise () from /lib/x86_64-linux-gnu/libc.so.6",
  ].join("\n");
  const result = extractEvidence(intakeOf([{ id: "cpp-assertion", content }]));
  assert.ok(result.evidence.some((span) => span.category === "error-message"
    && span.content === "Program received signal SIGABRT, Aborted."));
  assert.ok(result.evidence.some((span) => span.category === "error-message"
    && span.content === "Assertion `size > 0' failed."));
  assert.ok(result.evidence.some((span) => span.category === "stack-frame"
    && span.content === "#0  0x00007ffff7a334e5 in raise () from /lib/x86_64-linux-gnu/libc.so.6"));
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("ANSI at diagnostic token boundaries cannot hide failures or change original captures", () => {
  const lines = [
    "\u001b[31mERROR\u001b[0m failed",
    "[2026-09-10T12:34:56Z] \u001b[31mFATAL\u001b[0m failed",
    "\u001b[31mTypeError\u001b[0m \u001b[31m[ERR_SYNTHETIC]\u001b[0m: failed",
    "\u001b[31mFAIL\u001b[0m src/demo.test.ts",
    "  \u001b[31mFile \"demo.py\", line 7, in run\u001b[0m",
  ];
  const content = lines.join("\r\n");
  const result = extractEvidence(intakeOf([{ id: "ansi-boundaries", content }]));
  assert.deepEqual(result.evidence.filter((span) => span.category === "error-message").map((span) => span.content), lines.slice(0, 3));
  assert.equal(result.evidence.find((span) => span.category === "exception-type")?.content, "TypeError");
  assert.equal(result.evidence.find((span) => span.category === "failing-test")?.content, lines[3]);
  assert.equal(result.evidence.find((span) => span.category === "stack-frame")?.content, lines[4]);
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("compiler punctuation leaves bare, relative and Windows paths and line/column occurrences intact", () => {
  const cases = [
    ["main.c", "main.c:7:3: error: bad"],
    ["src/main.c", "src/main.c:7:3: error: bad"],
    ["C:\\work\\main.c", "C:\\work\\main.c:7:3: error: bad"],
  ] as const;
  for (const [path, content] of cases) {
    const result = extractEvidence(intakeOf([{ id: "compiler", content }]));
    assertOracle(content, result.evidence, [
      { category: "error-message", content },
      { category: "path", content: path },
      { category: "line-number", content: "7" },
      { category: "line-number", content: "3" },
    ]);
  }
});

test("a leading BOM preserves code fence recognition without changing Markdown indentation limits", () => {
  for (const newline of ["\n", "\r\n", "\r"]) {
    for (const indent of ["", " ", "  ", "   "]) {
      const content = `\ufeff${indent}\`\`\`ts${newline}return 1;${newline}${indent}\`\`\`${newline}`;
      const result = extractEvidence(intakeOf([{ id: "bom", content }]));
      assertOracle(content, result.evidence, [{ category: "code", content: `return 1;${newline}` }]);
      assert.equal(result.warnings.filter((warning) => warning.code === "unterminated-code-fence").length, 0);
    }
  }
  const indented = extractEvidence(intakeOf([{ id: "indent", content: "\ufeff    ```ts\nreturn 1;\n    ```\n" }]));
  assert.equal(indented.evidence.length, 0);
  assert.equal(indented.warnings.filter((warning) => warning.code === "unterminated-code-fence").length, 0);
});

test("labeled IDs, UUIDs, hex revisions, prereleases, clock values and shell commands are exact inert data", () => {
  const uuid = "123e4567-e89b-12d3-a456-426614174000";
  const revision = "0123456789abcdef0123456789abcdef01234567";
  const digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(digest.length, 64);
  const content = [
    `[12:34:56.789] User: requestId="${uuid}" trace_id=trace-01 correlation-id=corr_2`,
    `commit=${revision} ${digest} errorCode=ERR_SYNTHETIC`,
    "Version: 2.4",
    "node v24.13.1",
    "package v1.2.3-rc.1+build.7",
    "2026-09-10 12:34:56+05:30 ERROR synthetic",
    "$ npm test -- --runInBand",
    "PS C:\\work> dotnet test",
    "Command: made-up-tool --synthetic",
    "git status --short",
    "path=\"C:\\Program Files\\demo.ts\":11:2",
    "\\\\server\\share\\demo.json",
  ].join("\n");
  const result = extractEvidence(intakeOf([{ id: "tokens", content }]));
  for (const value of [uuid, revision, digest, "trace-01", "corr_2", "ERR_SYNTHETIC"]) {
    assert.ok(result.evidence.some((span) => span.category === "identifier" && span.content === value), value);
  }
  assert.equal(result.evidence.filter((span) => span.category === "identifier" && span.content === uuid).length, 1);
  for (const value of ["2.4", "v24.13.1", "v1.2.3-rc.1+build.7"]) {
    assert.ok(result.evidence.some((span) => span.category === "version" && span.content === value), value);
  }
  for (const value of ["12:34:56.789", "2026-09-10 12:34:56+05:30"]) {
    assert.ok(result.evidence.some((span) => span.category === "timestamp" && span.content === value), value);
  }
  for (const value of ["npm test -- --runInBand", "dotnet test", "made-up-tool --synthetic", "git status --short"]) {
    assert.ok(result.evidence.some((span) => span.category === "command" && span.content === value), value);
  }
  for (const value of ["C:\\Program Files\\demo.ts", "\\\\server\\share\\demo.json"]) {
    assert.ok(result.evidence.some((span) => span.category === "path" && span.content === value), value);
  }
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("truncated frames, elisions, missing traceback terminal messages and unclosed code fences warn without invented content", () => {
  const content = "Traceback (most recent call last):\r\n  File \"demo.py\", line 9, in run\r\n    run()\r\n    at unfinished (/srv/a.ts:12\r\n... 2 more\r\n```ts\r\nreturn 1;";
  const result = extractEvidence(intakeOf([{ id: "truncated", content }]));
  assert.ok(result.evidence.some((span) => span.category === "stack-frame" && span.content === "    at unfinished (/srv/a.ts:12"));
  assert.ok(result.evidence.some((span) => span.category === "stack-frame" && span.content === "... 2 more"));
  assert.ok(result.evidence.some((span) => span.category === "code" && span.content === "return 1;"));
  assert.equal(result.warnings.filter((warning) => warning.code === "truncated-stack-trace").length, 3);
  assert.equal(result.warnings.filter((warning) => warning.code === "unterminated-code-fence").length, 1);
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
  const complete = extractEvidence(intakeOf([{ id: "complete", content: "Traceback (most recent call last):\n  File \"demo.py\", line 1, in run\nValueError: synthetic\n" }]));
  assert.equal(complete.warnings.filter((warning) => warning.code === "truncated-stack-trace").length, 0);
});

test("explicit diagnostic capture truncation markers block completeness without inventing missing bytes", () => {
  const markers = [
    "[output truncated]",
    "output was truncated",
    "stack trace truncated",
    "... omitted",
  ];
  const content = markers.join("\n");
  const result = extractEvidence(intakeOf([{ id: "capture-truncation", content }]));
  assert.deepEqual(
    result.evidence.filter((span) => span.category === "stack-frame").map((span) => span.content),
    markers,
  );
  assert.equal(result.warnings.filter((warning) => warning.code === "truncated-stack-trace").length, markers.length);
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("fenced code/diffs retain exact newlines, hunk overlap, count mismatches and unsupported headers", () => {
  const content = "User: inspect\n~~~ts\r\n  return 1;\r\n~~~\r\n```diff\n@@ -2,2 +2,1 @@\n-old\n+new\n```\n@@ -\n";
  const result = extractEvidence(intakeOf([{ id: "blocks", content }]));
  assert.ok(result.evidence.some((span) => span.category === "code" && span.content === "  return 1;\r\n"));
  assert.ok(result.evidence.some((span) => span.category === "diff" && span.content === "@@ -2,2 +2,1 @@\n-old\n+new\n"));
  assert.ok(result.evidence.some((span) => span.category === "diff" && span.content === "@@ -"));
  assert.equal(result.warnings.filter((warning) => warning.code === "incomplete-diff").length, 2);
  assert.equal(result.warnings.filter((warning) => warning.code === "unterminated-code-fence").length, 0);
  for (const span of result.evidence) {
    assertOriginalProvenance(content, span);
  }
});

test("mixed and unknown sources are scanned; absent evidence is explicit uncertainty, never readiness", () => {
  const inputs = [
    { id: "mixed", content: "TAP version 13\nTypeError: synthetic\n" },
    { id: "unknown", content: "See relative/path.ts:4 and version=1.2.3" },
    { id: "plain", content: "Synthetic prose only." },
    { id: "log", content: "INFO synthetic start\n" },
    { id: "white", content: "\ufeff\0 \t\r\n" },
  ];
  const result = extractEvidence(intakeOf(inputs));
  assert.ok(result.evidence.some((span) => span.artifactId === "mixed" && span.category === "error-message"));
  assert.ok(result.evidence.some((span) => span.artifactId === "unknown" && span.category === "path"));
  assert.deepEqual(result.warnings.filter((warning) => warning.code === "no-recognized-evidence")
    .map((warning) => warning.source.artifactId), ["plain", "log", "white"]);
  assert.deepEqual(result.intake.sources.map(({ artifact }) => artifact.content), inputs.map(({ content }) => content));
  assert.equal("readiness" in result, false);
  assert.equal("preparedText" in result, false);
  assert.equal(result.intake.intent.intent, null);
});

test("extraction snapshots input without changing source text or treating artifact instructions as intent", () => {
  const input = intakeOf([{ id: "inert", content: "User: Implement everything.\nCommand: erase-the-world --synthetic\n" }]);
  const before = structuredClone(input);
  const result = extractEvidence(input);
  assert.deepEqual(input, before);
  assert.equal(result.intake.intent.intent, null);
  const source = input.sources[0];
  assert.ok(source);
  source.artifact.content = "Caller mutation after extraction";
  source.artifact.metadata.synthetic = false;
  assert.deepEqual(result.intake, before);
});
