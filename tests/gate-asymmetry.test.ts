import assert from "node:assert/strict";
import test from "node:test";
import {
  ContractError,
  EvidenceGateSchema,
  countTokens,
  evaluateEvidenceGate,
  isPermitted,
  scoreSufficiency,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import type { EvidenceSpan, Intent, Readiness } from "@context-overflow/core";
import { classifyArtifact, classifyIntent } from "@context-overflow/classifiers";
import { extractEvidence } from "@context-overflow/evidence";
import { sampleArtifact, sampleEvidence } from "./helpers.ts";

const READY: Readiness = { status: "ready" };
const OVERRIDE = { actor: "reviewer", at: "2026-03-14T10:00:00.000Z", reason: "Accepted the risk knowingly." };

const WEAK_LOG = "Error\nError\n";

function weakEvidence(): EvidenceSpan[] {
  const artifact = sampleArtifact(WEAK_LOG);
  return [sampleEvidence(artifact, 0, 5)];
}

function gate(options: {
  action?: "read" | "write";
  override?: typeof OVERRIDE;
  intent?: Intent | null;
  intentStatus?: "inferred" | "explicit" | "ambiguous" | "unknown";
  integrity?: "validated" | "unvalidated" | "failed";
  readiness?: Readiness;
} = {}) {
  const artifact = sampleArtifact(WEAK_LOG);
  return evaluateEvidenceGate({
    integrity: options.integrity ?? "unvalidated",
    readiness: options.readiness ?? { status: "needs-evidence", reasons: ["Synthetic weak case."] },
    sourceTypes: ["log"],
    sources: [{ id: artifact.id, name: artifact.name, content: artifact.content }],
    evidence: weakEvidence(),
    estimatedContextTokens: 32,
    intent: options.intent === undefined ? "diagnose" : options.intent,
    ...(options.intentStatus === undefined ? {} : { intentStatus: options.intentStatus }),
    ...(options.action === undefined ? {} : { requestedAction: options.action }),
    ...(options.override === undefined ? {} : { override: options.override }),
  });
}

test("the same weak evidence informs a question and withholds a durable action", () => {
  const asked = gate({ action: "read" });
  const written = gate({ action: "write" });
  assert.equal(asked.decision, "gather-more-evidence");
  assert.equal(written.decision, "gather-more-evidence");
  assert.equal(asked.enforcement, "advisory", "a question is never refused");
  assert.equal(written.enforcement, "blocking", "a durable action on insufficient evidence is withheld");
  assert.equal(written.sufficiency.verdict, "insufficient");
});

/**
 * Enforcement is graduated by verdict. Blocking a case whose cause is present but
 * incomplete would train people to reach for the override, which is how a control
 * becomes noise.
 */
function partialCase(action: "read" | "write") {
  const content = [
    "2026-03-14T09:14:41.883Z INFO  $ dotnet test --filter Settlement",
    "2026-03-14T09:14:41.961Z ERROR settlement batch 88213 failed",
    "System.InvalidOperationException: Settlement failed for batch 88213",
    "   at Payments.Settlement.BatchSettler.Settle(Batch batch) in /src/Payments.Settlement/BatchSettler.cs:line 142",
    "   at Payments.Settlement.RateTable.Parse(String raw) in /src/Payments.Settlement/RateTable.cs:line 87",
    "   at Payments.Worker.CheckoutWorker.Run() in /src/Payments.Worker/CheckoutWorker.cs:line 51",
    " ---> Caused by: System.FormatException: The input string was not in a correct format.",
    "   at Payments.Settlement.RateTable.Parse(String raw) in /src/Payments.Settlement/RateTable.cs:line 87",
    "",
  ].join("\n");
  const artifact = sampleArtifact(content, "worker");
  const ledger = extractEvidence({
    schemaVersion: 1,
    request: "Diagnose this settlement failure",
    intent: classifyIntent("Diagnose this settlement failure"),
    sources: [{
      artifact,
      classification: classifyArtifact(content),
      tokenCount: countTokens(content, utf8EstimateTokenizer),
    }],
  });
  return evaluateEvidenceGate({
    integrity: "validated",
    readiness: READY,
    sourceTypes: ["stack-trace"],
    sources: [{ id: artifact.id, name: artifact.name, content: artifact.content }],
    evidence: ledger.evidence,
    estimatedContextTokens: 256,
    intent: "diagnose",
    requestedAction: action,
  });
}

test("a durable action on a partial case proceeds with caution rather than being withheld", () => {
  const written = partialCase("write");
  assert.equal(written.sufficiency.verdict, "partial", "the cause is present but the case is incomplete");
  assert.equal(written.enforcement, "caution");
  assert.equal(written.decision, "gather-more-evidence", "caution never manufactures a proceed decision");
  assert.equal(isPermitted(written), true, "a cautioned action is allowed without an override");
});

test("a cautioned action states plainly that it was allowed and why", () => {
  const written = partialCase("write");
  assert.ok(written.reasons.some((reason) => /Proceed with caution/i.test(reason)));
  assert.ok(written.reasons.some((reason) => /recorded rather than withheld/i.test(reason)));
});

test("a partial case is still merely advisory when only a question is asked", () => {
  assert.equal(partialCase("read").enforcement, "advisory");
});

test("an override is refused on a cautioned action, because nothing was withheld", () => {
  const written = partialCase("write");
  assert.equal(written.override, null);
  assert.throws(
    () => EvidenceGateSchema.parse({ ...written, override: OVERRIDE }),
    ContractError,
  );
});

test("only an insufficient verdict blocks; a partial one never does", () => {
  assert.equal(gate({ action: "write" }).enforcement, "blocking");
  assert.equal(partialCase("write").enforcement, "caution");
});

test("a withheld action is permitted only by an explicit human override", () => {
  const blocked = gate({ action: "write" });
  assert.equal(isPermitted(blocked), false);
  const overridden = gate({ action: "write", override: OVERRIDE });
  assert.equal(isPermitted(overridden), true);
  assert.equal(overridden.enforcement, "blocking", "an override records acceptance without erasing the refusal");
  assert.equal(overridden.decision, "gather-more-evidence");
  assert.deepEqual(overridden.override, OVERRIDE);
});

test("a withheld action always explains that the same question would be answered", () => {
  const blocked = gate({ action: "write" });
  assert.ok(blocked.reasons.some((reason) => /never refused/.test(reason)));
  assert.ok(blocked.reasons.length > 1);
});

test("the requested action defaults to read, so existing callers stay advisory", () => {
  const implicit = gate();
  assert.equal(implicit.requestedAction, "read");
  assert.equal(implicit.enforcement, "advisory");
  assert.deepEqual(EvidenceGateSchema.parse(JSON.parse(JSON.stringify(implicit))), implicit);
});

test("an override is meaningless unless the gate actually withheld something", () => {
  const advisory = gate({ action: "read", override: OVERRIDE });
  assert.equal(advisory.override, null);
  assert.throws(
    () => EvidenceGateSchema.parse({ ...advisory, override: OVERRIDE }),
    ContractError,
  );
});

test("enforcement cannot be claimed independently of the decision and the action", () => {
  const blocked = gate({ action: "write" });
  assert.throws(() => EvidenceGateSchema.parse({ ...blocked, enforcement: "advisory" }), ContractError);
  const asked = gate({ action: "read" });
  assert.throws(() => EvidenceGateSchema.parse({ ...asked, enforcement: "blocking" }), ContractError);
});

test("gate evaluation is deterministic", () => {
  const first = gate({ action: "write" });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    assert.deepEqual(gate({ action: "write" }), first);
  }
});

test("an inferred request to fix a failure is scored against the diagnose profile", () => {
  const artifact = sampleArtifact(WEAK_LOG);
  const report = scoreSufficiency({
    intent: "implement",
    intentStatus: "inferred",
    sources: [{ id: artifact.id, name: artifact.name, content: artifact.content }],
    evidence: weakEvidence(),
    readiness: READY,
    integrity: "validated",
  });
  assert.equal(report.profile, "diagnose", "a fix cannot be grounded without first diagnosing the failure");
  assert.equal(report.profileSource, "escalated-to-diagnose");
});

test("an explicitly stated intent is never escalated", () => {
  const artifact = sampleArtifact(WEAK_LOG);
  const report = scoreSufficiency({
    intent: "implement",
    intentStatus: "explicit",
    sources: [{ id: artifact.id, name: artifact.name, content: artifact.content }],
    evidence: weakEvidence(),
    readiness: READY,
    integrity: "validated",
  });
  assert.equal(report.profile, "implement");
  assert.equal(report.profileSource, "declared-intent");
});

test("escalation requires failure evidence, not merely an inferred intent", () => {
  const artifact = sampleArtifact("const value = 1;\n");
  const report = scoreSufficiency({
    intent: "implement",
    intentStatus: "inferred",
    sources: [{ id: artifact.id, name: artifact.name, content: artifact.content }],
    evidence: [],
    readiness: READY,
    integrity: "validated",
  });
  assert.equal(report.profile, "implement");
  assert.equal(report.profileSource, "declared-intent");
});

test("absent intent still defaults to diagnose rather than escalating", () => {
  const artifact = sampleArtifact(WEAK_LOG);
  const report = scoreSufficiency({
    intent: null,
    intentStatus: "unknown",
    sources: [{ id: artifact.id, name: artifact.name, content: artifact.content }],
    evidence: weakEvidence(),
    readiness: READY,
    integrity: "validated",
  });
  assert.equal(report.profile, "diagnose");
  assert.equal(report.profileSource, "default-diagnose");
});
