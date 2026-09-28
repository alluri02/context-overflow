import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  ArtifactClassificationSchema,
  ContractError,
  IntentSchema,
  createArtifact,
  decodeUtf8,
  hashBytes,
} from "@context-overflow/core";
import type { ArtifactType, Intent } from "@context-overflow/core";
import { classifyArtifact, classifyIntent } from "@context-overflow/classifiers";

const families: readonly [string, ArtifactType][] = [
  ["test-output.tap", "test-output"],
  ["compiler.log", "build-output"],
  ["stack-trace.txt", "stack-trace"],
  ["generic.log", "log"],
  ["source.ts", "source"],
  ["change.diff", "diff"],
  ["issue.txt", "issue"],
  ["chat.txt", "chat"],
];

test("synthetic fixtures deterministically cover every advertised artifact family", async () => {
  for (const [name, type] of families) {
    const bytes = await readFile(new URL(`../fixtures/intake/${name}`, import.meta.url));
    const content = decodeUtf8(bytes);
    const result = classifyArtifact(content);
    assert.equal(result.status, "recognized", name);
    assert.equal(result.type, type, name);
    assert.deepEqual(result.candidates.map((candidate) => candidate.type), [type]);
    assert.deepEqual(classifyArtifact(content), result);
    assert.deepEqual(ArtifactClassificationSchema.parse(JSON.parse(JSON.stringify(result))), result);
    const artifact = createArtifact({ id: "fixture", type: result.type, name, content, timestamp: null, metadata: { synthetic: true } });
    assert.equal(artifact.hash, hashBytes(bytes));
    assert.deepEqual(Buffer.from(artifact.content, "utf8"), bytes);
  }
});

test("classification-only BOM, ANSI, and line-ending handling never alters source bytes", () => {
  const line = "example.ts(7,3): error TS2322: Synthetic compiler error.";
  const plain = classifyArtifact(`${line}\n`);
  for (const content of [`${line}\r\n`, `\ufeff${line}\n`, `\u001b[31m${line}\u001b[0m\r\n`, `${line}\r`]) {
    assert.deepEqual(classifyArtifact(content), plain);
    const bytes = Buffer.from(content);
    assert.deepEqual(Buffer.from(content), bytes);
    assert.notEqual(hashBytes(bytes), hashBytes(Buffer.from(`${line}\n`)));
  }
});

test("mixed sources expose candidates rather than selecting or splitting a source", async () => {
  const content = decodeUtf8(await readFile(new URL("../fixtures/intake/mixed.txt", import.meta.url)));
  const result = classifyArtifact(content);
  assert.equal(result.type, "unknown");
  assert.equal(result.status, "mixed");
  assert.deepEqual(result.candidates.map((candidate) => candidate.type), ["test-output", "stack-trace"]);
  const reversed = classifyArtifact("TypeError: Synthetic failure\nTAP version 13\n");
  assert.deepEqual(reversed.candidates.map((candidate) => candidate.type), ["test-output", "stack-trace"]);
});

test("unknown and marker-free contents remain unknown, including nonempty whitespace, BOM and NUL", async () => {
  const fixture = decodeUtf8(await readFile(new URL("../fixtures/intake/unknown.txt", import.meta.url)));
  for (const text of [fixture, "", " \t\r\n", "\ufeff", "\0", "test source build log diff issue chat", "fix the bug"]) {
    const result = classifyArtifact(text);
    assert.equal(result.status, "unknown", JSON.stringify(text));
    assert.equal(result.type, "unknown");
    assert.deepEqual(result.candidates, []);
  }
  assert.throws(() => classifyArtifact("\ud800"), ContractError);
});

test("representative runner, compiler, trace, log, code and transcript signatures are supported", () => {
  const cases: readonly [string, ArtifactType][] = [
    ["Test Suites: 1 failed, 2 passed, 3 total", "test-output"],
    ["================ 1 failed, 2 passed in 0.1s ================", "test-output"],
    ["Passed! - Failed: 0, Passed: 2, Skipped: 0, Total: 2", "test-output"],
    ["--- FAIL: TestSynthetic (0.01s)", "test-output"],
    ["example.c:7:3: error: synthetic compiler error", "build-output"],
    ["error[E0308]: synthetic type mismatch", "build-output"],
    ["error TS2322: synthetic type mismatch", "build-output"],
    ["BUILD SUCCESSFUL in 1s", "build-output"],
    ["Traceback (most recent call last):\n  File \"example.py\", line 3, in synthetic", "stack-trace"],
    ["java.lang.IllegalStateException: Synthetic failure\n    at Example.main(Example.java:9)", "stack-trace"],
    ["System.InvalidOperationException: Synthetic failure\n   at Example.Run() in example.cs:line 7", "stack-trace"],
    ["[INFO] synthetic start\nWARN synthetic pause", "log"],
    ['{"timestamp":"2026-09-15T12:00:00Z","level":"ERROR","message":"Synthetic failure"}', "log"],
    ['{"t":"2026-09-15T12:00:00Z","l":"Error","x":"System.TimeoutException: Synthetic failure"}', "log"],
    ['{"@t":"2026-09-15T12:00:00Z","@l":"Error","@x":"System.TimeoutException: Synthetic failure"}', "log"],
    ["def synthetic(value):\n    return value", "source"],
    ["pub fn synthetic() {}", "source"],
    ["func synthetic() {}", "source"],
    ["interface Synthetic { name: string }", "source"],
    ["--- example.old\n+++ example.new\n@@ -1 +1 @@\n-old\n+new", "diff"],
    ["Expected behavior: a synthetic result", "issue"],
    ["User: Synthetic request\nAssistant: Synthetic response", "chat"],
  ];
  for (const [content, type] of cases) {
    assert.equal(classifyArtifact(content).type, type, content);
  }
});

const requests: Readonly<Record<Intent, string>> = {
  diagnose: "Diagnose why the test fails.",
  explain: "Explain this stack trace.",
  summarize: "Summarize these logs.",
  review: "Review this patch for correctness.",
  implement: "Implement the requested parser.",
};

test("all five intents are inferred deterministically from separate English task requests", () => {
  for (const intent of IntentSchema.options) {
    const result = classifyIntent(requests[intent]);
    assert.equal(result.method, "deterministic-v1");
    assert.equal(result.status, "inferred");
    assert.equal(result.intent, intent);
    assert.deepEqual(result.candidates, [intent]);
    assert.deepEqual(classifyIntent(requests[intent].toUpperCase()), result);
  }
});

test("each explicit override wins over conflicting, ambiguous, unknown or absent request keywords", () => {
  for (const intent of IntentSchema.options) {
    for (const request of [null, "Please help.", "Review and implement this change.", "Do not implement anything."]) {
      const result = classifyIntent(request, intent);
      assert.equal(result.status, "explicit");
      assert.equal(result.method, "explicit-override");
      assert.equal(result.intent, intent);
      assert.deepEqual(result.candidates, [intent]);
    }
  }
});

test("intent ambiguity, negation, conditional requests and missing context never select a task", () => {
  const multiple = classifyIntent("Explain, summarize, review, diagnose and implement.");
  assert.equal(multiple.status, "ambiguous");
  assert.equal(multiple.intent, null);
  assert.deepEqual(multiple.candidates, IntentSchema.options);
  for (const request of ["Do not implement this.", "Don't fix this.", "Don\u2019t fix this.", "You shouldn't implement this.", "Fix nothing.", "Review it if needed.", "Explain without changing it."]) {
    const result = classifyIntent(request);
    assert.equal(result.status, "ambiguous", request);
    assert.equal(result.intent, null);
    assert.ok(result.candidates.length > 0);
  }
  for (const request of [null, "Please help.", "\u3053\u3093\u306b\u3061\u306f"]) {
    const result = classifyIntent(request);
    assert.equal(result.status, "unknown");
    assert.equal(result.intent, null);
    assert.deepEqual(result.candidates, []);
  }
});

test("intent requests must be well-formed, nonblank and within the inclusive UTF-8 byte limit", () => {
  for (const request of ["", " \t\r\n", "\ud800", "x".repeat(16 * 1024 + 1), "\u00e9".repeat(8193)]) {
    assert.throws(() => classifyIntent(request), ContractError);
    assert.throws(() => classifyIntent(request, "review"), ContractError);
  }
  assert.equal(classifyIntent("\u00e9".repeat(8192)).status, "unknown");
  assert.equal(classifyIntent("summarize" + " ".repeat(16 * 1024 - 9)).intent, "summarize");
  // Deliberately exercise an untyped caller; invalid overrides must never become intent.
  // @ts-expect-error Unsupported intent is invalid at both the type and runtime boundaries.
  assert.throws(() => classifyIntent(null, "execute"), ContractError);
});

test("browser console and dev-server output is recognized as log and stack-trace evidence", () => {
  const types = (text: string) => classifyArtifact(text).candidates.map(({ type }) => type);
  assert.deepEqual(types("[webpack-dev-server] App updated. Recompiling...\n[HMR] Waiting for update signal from WDS..."), ["log"]);
  assert.deepEqual(types("[next] compiled client and server successfully in 1.2s"), ["log"]);
  assert.deepEqual(types("Warning: Cannot update a component while rendering a different component."), ["log"]);
  assert.deepEqual(types("Uncaught (in promise) TypeError: Failed to fetch"), ["stack-trace"]);
  assert.deepEqual(types("Uncaught DOMException: Failed to execute 'querySelector'"), ["stack-trace"]);
  // Ordinary bracketed notes and prose warnings stay unclassified.
  assert.deepEqual(types("[note] remember to rebase\nwarning: lowercase prose is not a console warning"), []);
});