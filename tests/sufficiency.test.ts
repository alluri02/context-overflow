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

test("v1 behavior freeze: every intent has golden weights, score, and verdict", () => {
  const golden = {
    diagnose: {
      weights: [20, 15, 16, 25, 16, 8],
      percent: 88,
    },
    explain: {
      weights: [12, 18, 15, 20, 25, 10],
      percent: 90,
    },
    summarize: {
      weights: [34, 20, 16, 15, 10, 5],
      percent: 93,
    },
    review: {
      weights: [8, 10, 17, 12, 43, 10],
      percent: 94,
    },
    implement: {
      weights: [8, 8, 12, 10, 47, 15],
      percent: 95,
    },
  } as const;
  const sources = [{ id: "code", name: "/workspace/src/RateTable.cs", content: "class RateTable {}\n" }];
  const evidence = [
    spanOf("code", "FAIL settlement", 0, "error-message"),
    spanOf("code", "System.FormatException", 30, "exception-type"),
    spanOf("code", "at RateTable.Parse", 60, "stack-frame"),
    spanOf("code", "/src/RateTable.cs", 90, "path"),
    spanOf("code", "dotnet test", 120, "command"),
  ];
  for (const intent of ["diagnose", "explain", "summarize", "review", "implement"] as const) {
    const report = score({ sources, evidence, intent });
    assert.equal(report.requirements.reduce((sum, requirement) => sum + requirement.weight, 0), 100, intent);
    assert.deepEqual(report.requirements.map((requirement) => requirement.weight), golden[intent].weights, intent);
    assert.equal(report.percent, golden[intent].percent, intent);
    assert.equal(report.verdict, "partial", intent);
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

test("v1 limitation characterization: an unrelated exception resolves a dangling causal chain", () => {
  const log = [
    "ERROR settling batch",
    "System.InvalidOperationException: Failed to settle.",
    "   at Outer.Settle() in /src/Outer.cs:line 12",
    " ---> [inner exception elided by log rotation]",
    "",
  ].join("\n");
  const unrelated = "System.FormatException: unrelated background job\n";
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
    sources: [{ id: "log", name: "worker.log", content: log }, { id: "unrelated", name: "other.log", content: unrelated }],
    evidence: [
      spanOf("log", "ERROR settling batch", 0, "error-message"),
      spanOf("log", "System.InvalidOperationException", 30, "exception-type"),
      spanOf("log", "   at Outer.Settle()", 80, "stack-frame"),
      spanOf("log", "/src/Outer.cs", 140, "path"),
      spanOf("unrelated", "System.FormatException", 0, "exception-type"),
    ],
  });
  assert.ok(after.percent > before.percent);
  assert.equal(after.requirements.find((requirement) => requirement.id === "causal-chain")?.status, "present");
  assert.equal(after.requirements.find((requirement) => requirement.id === "reproduction")?.status, "absent");
  const delta = compareSufficiency(before, after);
  assert.equal(delta.delta, after.percent - before.percent);
  assert.ok(delta.resolved.includes("causal-chain"));
  assert.deepEqual(delta.regressed, []);
});

test("v1 limitation characterization: an unrelated command receives reproduction credit", () => {
  const report = score({
    sources: [
      { id: "failure", name: "failure.log", content: "ERROR settlement failed\n" },
      { id: "unrelated", name: "maintenance.log", content: "Command: npm run clean\n" },
    ],
    evidence: [
      spanOf("failure", "ERROR settlement failed", 0, "error-message"),
      spanOf("unrelated", "npm run clean", 0, "command"),
    ],
  });
  const reproduction = report.requirements.find((requirement) => requirement.id === "reproduction");
  assert.equal(reproduction?.status, "present");
  assert.equal(reproduction?.observed, 1);
  assert.equal(reproduction?.satisfiedBy.length, 1);
});

test("references are only counted when they name an actual file", () => {
  const report = score({
    sources: [{ id: "log", name: "worker.log", content: "retry 1/3 then 2/3\n" }],
    evidence: [spanOf("log", "1/3", 0, "path"), spanOf("log", "2/3", 10, "path")],
  });
  assert.deepEqual(report.namedButAbsent, []);
  assert.match(report.requirements.find((requirement) => requirement.id === "implicated-source")?.finding ?? "", /no source file is named/);
});

test("v1 limitation characterization: a same-basename file falsely proves source coverage", () => {
  const report = score({
    sources: [{ id: "code", name: "C:\\work\\unrelated\\RateTable.cs", content: "class UnrelatedRateTable {}\n" }],
    evidence: [spanOf("code", "/src/Payments/RateTable.cs", 0, "path")],
  });
  assert.deepEqual(report.namedButAbsent, []);
  assert.equal(report.requirements.find((requirement) => requirement.id === "implicated-source")?.status, "present");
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
