import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { runCli, temporaryDirectory } from "./cli-helpers.ts";

const SOURCE = ["--source-id", "build", "fixtures/foundation/build.log"];
const REQUEST = ["--request", "Fix this failing build"];

test("a question is informed and exits successfully even on weak evidence", () => {
  const result = runCli(["gate", "--action", "read", ...REQUEST, ...SOURCE]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Requested action: read/);
  assert.match(result.stdout, /Decision: gather-more-evidence \(advisory\)/);
});

test("a durable action on the same evidence is withheld with an observable status", () => {
  const result = runCli(["gate", "--action", "write", ...REQUEST, ...SOURCE]);
  assert.equal(result.status, 2, "a refusal that only prints is not a control");
  assert.match(result.stdout, /Decision: gather-more-evidence \(blocking\)/);
  assert.match(result.stdout, /never refused/);
});

test("a partial case proceeds with caution instead of being withheld", async (context) => {
  const directory = await temporaryDirectory(context);
  const path = join(directory, "partial.log");
  await writeFile(path, [
    "2026-03-14T09:14:41.883Z INFO  $ dotnet test --filter Settlement",
    "2026-03-14T09:14:41.961Z ERROR settlement batch 88213 failed",
    "System.InvalidOperationException: Settlement failed for batch 88213",
    "   at Payments.Settlement.BatchSettler.Settle(Batch batch) in /src/Payments.Settlement/BatchSettler.cs:line 142",
    "   at Payments.Settlement.RateTable.Parse(String raw) in /src/Payments.Settlement/RateTable.cs:line 87",
    "   at Payments.Worker.CheckoutWorker.Run() in /src/Payments.Worker/CheckoutWorker.cs:line 51",
    " ---> Caused by: System.FormatException: The input string was not in a correct format.",
    "   at Payments.Settlement.RateTable.Parse(String raw) in /src/Payments.Settlement/RateTable.cs:line 87",
    "",
  ].join("\n"), "utf8");
  const result = runCli([
    "gate", "--action", "write", "--request", "Diagnose this settlement failure", "--source-id", "worker", path,
  ]);
  assert.equal(result.status, 0, "a cautioned action proceeds without an override");
  assert.match(result.stdout, /Decision: gather-more-evidence \(caution\)/);
  assert.match(result.stdout, /PROCEED WITH CAUTION/);
  assert.doesNotMatch(result.stdout, /\(blocking\)/);
});

test("an override lets the caller proceed while leaving the refusal on the record", () => {
  const result = runCli([
    "gate", "--action", "write", "--override", "reviewer", "--reason", "Accepted knowingly",
    ...REQUEST, ...SOURCE,
  ]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Decision: gather-more-evidence \(blocking\)/);
  assert.match(result.stdout, /Override: recorded by reviewer/);
  assert.match(result.stdout, /Reason: Accepted knowingly/);
});

test("a reason without an actor is refused, because an audit trail needs one", () => {
  const result = runCli(["gate", "--action", "write", "--reason", "no actor", ...REQUEST, ...SOURCE]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires --override/);
});

test("an unrecognized action is refused rather than silently treated as advisory", () => {
  const result = runCli(["gate", "--action", "merge", ...REQUEST, ...SOURCE]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--action must be read/);
});

test("asking to fix a failure is scored against the diagnose profile and says so", () => {
  const result = runCli(["gate", "--action", "read", ...REQUEST, ...SOURCE]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /profile diagnose \(escalated-to-diagnose\)/);
});

test("JSON output carries the action, enforcement and override", () => {
  const result = runCli(["gate", "--action", "write", "--json", "--override", "reviewer", ...REQUEST, ...SOURCE]);
  assert.equal(result.status, 0);
  const gate = JSON.parse(result.stdout) as {
    requestedAction: string;
    enforcement: string;
    override: { actor: string } | null;
    decision: string;
  };
  assert.equal(gate.requestedAction, "write");
  assert.equal(gate.enforcement, "blocking");
  assert.equal(gate.decision, "gather-more-evidence");
  assert.equal(gate.override?.actor, "reviewer");
});

test("v1 behavior freeze: gate CLI scores raw supplied sources before validation", () => {
  const result = runCli(["gate", "--action", "read", "--json", ...REQUEST, ...SOURCE]);
  assert.equal(result.status, 0, result.stderr);
  const gate = JSON.parse(result.stdout) as {
    method: string;
    inputs: { integrity: string; readiness: string };
    sufficiency: { method: string; blockers: string[] };
    sufficiencyV2: {
      mode: string;
      enforcementAuthority: string;
      raw: { phase: string; effectiveVerdict: string };
      prepared: null;
    };
  };
  assert.equal(gate.method, "evidence-gate-v1");
  assert.equal(gate.inputs.integrity, "unvalidated");
  assert.equal(gate.inputs.readiness, "unvalidated");
  assert.equal(gate.sufficiency.method, "evidence-sufficiency-v1");
  assert.match(gate.sufficiency.blockers.join(" "), /integrity is not validated/);
  assert.equal(gate.sufficiencyV2.mode, "shadow");
  assert.equal(gate.sufficiencyV2.enforcementAuthority, "v1");
  assert.equal(gate.sufficiencyV2.raw.phase, "raw");
  assert.equal(gate.sufficiencyV2.prepared, null);
});

test("the gate command is documented in help", () => {
  const result = runCli(["--help"]);
  assert.equal(result.status, 0);
  assert.ok(result.stdout.includes("context-overflow gate"));
  assert.match(result.stdout, /advisory on\s*\nread and enforced on write/);
  assert.match(result.stdout, /proceeds with caution and exits 0/);
});
