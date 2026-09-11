import assert from "node:assert/strict";
import test from "node:test";
import { runCli } from "./cli-helpers.ts";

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

test("the gate command is documented in help", () => {
  const result = runCli(["--help"]);
  assert.equal(result.status, 0);
  assert.ok(result.stdout.includes("context-overflow gate"));
  assert.match(result.stdout, /advisory on\s*\nread and blocking on write/);
});
