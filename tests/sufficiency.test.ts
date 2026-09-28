import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSufficiency, evaluateEvidenceGate, formatSufficiency, scoreSufficiency,
  SufficiencyReportSchema, EvidenceGateSchema, evidenceIdFor, hashText, sourceRangeFor,
} from "@context-overflow/core";
import type { EvidenceCategory, EvidenceSpan, Intent, Readiness } from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";
import { intakeOf } from "./evidence-helpers.ts";

function spanOf(sourceId: string, content: string, start: number, category: EvidenceCategory): EvidenceSpan {
  const padded = `${" ".repeat(start)}${content}`;
  const range = sourceRangeFor(padded, start, start + content.length);
  return {
    id: evidenceIdFor(sourceId, range, category), artifactId: sourceId, range, content, category,
    confidence: 0.9, protectionReason: "synthetic test occurrence", hash: hashText(content),
  };
}

function score(options: {
  sources: { id: string; name: string; content: string }[];
  evidence: EvidenceSpan[];
  intent?: Intent | null;
  readiness?: Readiness;
  integrity?: "validated" | "unvalidated" | "failed";
}) {
  return scoreSufficiency({
    intent: "intent" in options ? options.intent ?? null : "diagnose",
    sources: options.sources,
    evidence: options.evidence,
    readiness: options.readiness ?? { status: "ready" },
    integrity: options.integrity ?? "validated",
  });
}

test("an empty context scores zero and never claims sufficiency", () => {
  const report = score({ sources: [{ id: "note", name: "note.txt", content: "nothing useful happened\n" }], evidence: [] });
  assert.equal(report.percent, 0);
  assert.equal(report.verdict, "insufficient");
  assert.equal(report.requirements.length, 6);
  assert.ok(report.requirements.every((requirement) => requirement.status !== "present" || requirement.weight === 0));
  assert.match(report.statement, /^Evidence sufficiency: 0% /);
  assert.deepEqual(SufficiencyReportSchema.parse(report), report);
});

test("requirement weights sum to one hundred for every intent profile", () => {
  for (const intent of ["diagnose", "explain", "summarize", "review", "implement"] as const) {
    const report = score({ sources: [{ id: "a", name: "a.log", content: "x\n" }], evidence: [], intent });
    assert.equal(report.requirements.reduce((sum, requirement) => sum + requirement.weight, 0), 100, intent);
    assert.equal(report.profile, intent);
    assert.equal(report.profileSource, "declared-intent");
  }
  const unknown = score({ sources: [{ id: "a", name: "a.log", content: "x\n" }], evidence: [], intent: null });
  assert.equal(unknown.profile, "diagnose");
  assert.equal(unknown.profileSource, "default-diagnose");
});

test("a declared causal chain whose inner failure is absent is reported as absent, not partial", () => {
  const content = [
    "ERROR settling batch",
    "System.InvalidOperationException: Failed to settle.",
    "   at Outer.Settle() in /src/Outer.cs:line 12",
    " ---> [inner exception elided by log rotation]",
    "",
  ].join("\n");
  const report = score({
    sources: [{ id: "log", name: "worker.log", content }],
    evidence: [
      spanOf("log", "ERROR settling batch", 0, "error-message"),
      spanOf("log", "System.InvalidOperationException", 30, "exception-type"),
      spanOf("log", "   at Outer.Settle() in /src/Outer.cs:line 12", 80, "stack-frame"),
      spanOf("log", "/src/Outer.cs", 140, "path"),
    ],
  });
  const chain = report.requirements.find((requirement) => requirement.id === "causal-chain");
  assert.equal(chain?.status, "absent");
  assert.match(chain?.finding ?? "", /not present in the context you provided/);
  assert.equal(report.requirements.find((requirement) => requirement.id === "failure-location")?.status, "partial");
  assert.equal(report.namedButAbsent[0]?.reference, "/src/Outer.cs");
  assert.match(report.statement, /inner exception this failure points at/);
});

test("supplying the artifact that resolves the chain raises the score and clears the named reference", () => {
  const log = [
    "ERROR settling batch",
    "System.InvalidOperationException: Failed to settle.",
    "   at Outer.Settle() in /src/Outer.cs:line 12",
    " ---> [inner exception elided by log rotation]",
    "",
  ].join("\n");
  const inner = "System.FormatException: bad input\nCommand: dotnet run\n";
  const before = score({
    sources: [{ id: "log", name: "worker.log", content: log }],
    evidence: [
      spanOf("log", "ERROR settling batch", 0, "error-message"),
      spanOf("log", "System.InvalidOperationException", 30, "exception-type"),
      spanOf("log", "   at Outer.Settle()", 80, "stack-frame"),
      spanOf("log", "/src/Outer.cs", 140, "path"),
    ],
  });
  const after = score({
    sources: [{ id: "log", name: "worker.log", content: log }, { id: "inner", name: "inner.txt", content: inner }],
    evidence: [
      spanOf("log", "ERROR settling batch", 0, "error-message"),
      spanOf("log", "System.InvalidOperationException", 30, "exception-type"),
      spanOf("log", "   at Outer.Settle()", 80, "stack-frame"),
      spanOf("log", "/src/Outer.cs", 140, "path"),
      spanOf("inner", "System.FormatException", 0, "exception-type"),
      spanOf("inner", "   at Inner.Parse()", 40, "stack-frame"),
      spanOf("inner", "dotnet run", 80, "command"),
      spanOf("inner", "inner.txt", 120, "path"),
    ],
  });
  assert.ok(after.percent > before.percent);
  assert.equal(after.requirements.find((requirement) => requirement.id === "causal-chain")?.status, "present");
  assert.equal(after.requirements.find((requirement) => requirement.id === "reproduction")?.status, "present");
  const delta = compareSufficiency(before, after);
  assert.equal(delta.delta, after.percent - before.percent);
  assert.ok(delta.resolved.includes("causal-chain"));
  assert.deepEqual(delta.regressed, []);
  assert.deepEqual(delta.suppliedReferences, []);
});

test("references are only counted when they name an actual file", () => {
  const report = score({
    sources: [{ id: "log", name: "worker.log", content: "retry 1/3 then 2/3\n" }],
    evidence: [spanOf("log", "1/3", 0, "path"), spanOf("log", "2/3", 10, "path")],
  });
  assert.deepEqual(report.namedButAbsent, []);
  assert.match(report.requirements.find((requirement) => requirement.id === "implicated-source")?.finding ?? "", /no source file is named/);
});

test("a supplied file is recognized by basename regardless of directory spelling", () => {
  const report = score({
    sources: [{ id: "code", name: "C:\\work\\src\\RateTable.cs", content: "class RateTable {}\n" }],
    evidence: [spanOf("code", "/src/Payments/RateTable.cs", 0, "path")],
  });
  assert.deepEqual(report.namedButAbsent, []);
  assert.equal(report.requirements.find((requirement) => requirement.id === "implicated-source")?.status, "present");
});

test("dependency files and files on passing lines are not named as missing", () => {
  const content = [
    " ✓ tests/cart.test.ts (4 tests) 812ms",
    "ok 3 - tests/tax.test.ts",
    "    at render (node_modules/react-dom/cjs/react-dom.js:120:5)",
    "  File \"/usr/lib/python3/site-packages/django/core/base.py\", line 55",
    "    at applyDiscounts (src/pricing/discount.ts:21:13)",
  ].join("\n");
  const at = (text: string) => content.indexOf(text);
  const report = score({
    sources: [{ id: "log", name: "ci.log", content }],
    evidence: [
      spanOf("log", "tests/cart.test.ts", at("tests/cart.test.ts"), "path"),
      spanOf("log", "tests/tax.test.ts", at("tests/tax.test.ts"), "path"),
      spanOf("log", "node_modules/react-dom/cjs/react-dom.js", at("node_modules/"), "path"),
      spanOf("log", "/usr/lib/python3/site-packages/django/core/base.py", at("/usr/lib"), "path"),
      spanOf("log", "src/pricing/discount.ts", at("src/pricing"), "path"),
    ],
  });
  assert.deepEqual(report.namedButAbsent.map(({ reference }) => reference), ["src/pricing/discount.ts"]);
});

test("integrity and readiness blockers force an insufficient verdict and a gather decision", () => {
  for (const broken of [
    { integrity: "failed" as const, readiness: { status: "ready" as const } },
    { integrity: "validated" as const, readiness: { status: "blocked" as const, reasons: ["Conflicting outcomes."] } },
  ]) {
    const report = score({
      sources: [{ id: "log", name: "a.log", content: "ERROR x\n" }],
      evidence: [spanOf("log", "ERROR x", 0, "error-message")],
      ...broken,
    });
    assert.ok(report.blockers.length > 0);
    assert.notEqual(report.verdict, "sufficient");
  }
});

test("a one-sided assertion requests the missing value without changing sufficiency arithmetic", () => {
  const reportFor = (detail: string) => {
    const content = `AssertionError: values differ\n${detail}\n`;
    const ledger = extractEvidence(intakeOf([{ id: "assertion", content }], "diagnose"));
    return score({
      sources: [{ id: "assertion", name: "assertion.log", content }],
      evidence: ledger.evidence,
    });
  };
  const expectedOnly = reportFor("Expected: valid-token");
  const receivedOnly = reportFor("Received: stale-token");
  const complete = reportFor("Expected: valid-token\nReceived: stale-token");
  assert.match(expectedOnly.requirements.find((item) => item.id === "causal-chain")?.nextAction ?? "", /received value/i);
  assert.match(receivedOnly.requirements.find((item) => item.id === "causal-chain")?.nextAction ?? "", /expected value/i);
  assert.doesNotMatch(complete.requirements.find((item) => item.id === "causal-chain")?.nextAction ?? "", /expected value|received value/i);
  assert.equal(expectedOnly.percent, complete.percent);
  assert.equal(receivedOnly.percent, complete.percent);
  assert.equal(expectedOnly.verdict, complete.verdict);
  assert.equal(receivedOnly.verdict, complete.verdict);
});

test("the scored report is deterministic and its rendering names every gap", () => {
  const input = {
    sources: [{ id: "log", name: "a.log", content: "ERROR x\n ---> nothing\n" }],
    evidence: [spanOf("log", "ERROR x", 0, "error-message")],
  };
  const first = score(input);
  const second = score(input);
  assert.deepEqual(first, second);
  const rendered = formatSufficiency(first);
  for (const requirement of first.requirements) {
    assert.ok(rendered.includes(requirement.label), requirement.id);
  }
  assert.match(rendered, /not a probability, a confidence score, a correctness guarantee/);
});

test("the gate only proceeds when every required class is present over recognized, validated sources", () => {
  const content = [
    "FAIL settlement",
    "System.FormatException: bad input",
    "   at Payments.RateTable.Parse(String raw) in /src/RateTable.cs:line 87",
    " ---> System.OverflowException: inner",
    "Command: dotnet run --project src",
    "",
  ].join("\n");
  const ledger = extractEvidence(intakeOf([{ id: "RateTable.cs", content }], "diagnose"));
  const gate = evaluateEvidenceGate({
    integrity: "validated", readiness: { status: "ready" },
    sourceTypes: ["stack-trace"],
    sources: [{ id: "RateTable.cs", name: "RateTable.cs", content }],
    evidence: ledger.evidence, estimatedContextTokens: 400, intent: "diagnose",
  });
  assert.deepEqual(EvidenceGateSchema.parse(gate), gate);
  assert.equal(gate.sufficiency.verdict, "sufficient");
  assert.equal(gate.decision, "proceed");
  assert.equal(gate.sufficiency.percent, 100);
  assert.deepEqual(gate.sufficiency.namedButAbsent, []);
  assert.match(gate.reasons.join(" "), /Every required evidence class/);
  const blocked = evaluateEvidenceGate({
    integrity: "validated", readiness: { status: "ready" },
    sourceTypes: ["unknown"],
    sources: [{ id: "RateTable.cs", name: "RateTable.cs", content }],
    evidence: ledger.evidence, estimatedContextTokens: 400, intent: "diagnose",
  });
  assert.equal(blocked.decision, "gather-more-evidence");
});

test("a forged gate that claims proceed without sufficiency is rejected by its own contract", () => {
  const gate = evaluateEvidenceGate({
    integrity: "validated", readiness: { status: "ready" },
    sourceTypes: ["log"],
    sources: [{ id: "log", name: "a.log", content: "ERROR x\n" }],
    evidence: [spanOf("log", "ERROR x", 0, "error-message")],
    estimatedContextTokens: 10, intent: "diagnose",
  });
  assert.equal(gate.decision, "gather-more-evidence");
  assert.throws(() => EvidenceGateSchema.parse({ ...gate, decision: "proceed" }), /validated integrity/);
  assert.throws(() => SufficiencyReportSchema.parse({ ...gate.sufficiency, percent: 100 }), /exact sum of earned requirement credit/);
  assert.throws(() => SufficiencyReportSchema.parse({ ...gate.sufficiency, verdict: "sufficient" }), /every required evidence class present/);
});
