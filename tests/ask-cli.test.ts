import assert from "node:assert/strict";
import test from "node:test";
import { runCli, temporaryDirectory } from "./cli-helpers.ts";

const COMPLETE = "fixtures/ask/full-test-run.tap";
const MISSING = "fixtures/ask/missing-the-cause.tap";

function ask(args: string[], directory: string) {
  return runCli(["ask", ...args, "--store", directory]);
}

test("a noisy but complete paste is reduced and the prepared prompt is printed", async (context) => {
  const directory = await temporaryDirectory(context);
  const result = ask(["Fix this failing test", "--log", COMPLETE], directory);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Original: ~[\d,]+ tokens {4}Prepared: ~[\d,]+ tokens/);
  const before = Number(/Original: ~([\d,]+)/.exec(result.stdout)?.[1]?.replace(/,/g, ""));
  const after = Number(/Prepared: ~([\d,]+)/.exec(result.stdout)?.[1]?.replace(/,/g, ""));
  assert.ok(before > 0 && after > 0);
  assert.ok(after < before / 2, `expected substantial reduction, got ${before} -> ${after}`);
});

test("the failing test survives the reduction that removed the passing ones", async (context) => {
  const directory = await temporaryDirectory(context);
  const result = ask(["Fix this failing test", "--log", COMPLETE], directory);
  assert.match(result.stdout, /not ok 421/, "the signal must survive");
  assert.match(result.stdout, /RateTable\.cs:87/, "the implicated location must survive");
  assert.match(result.stdout, /fold-success/, "removed passes must remain retrievable, not deleted");
  assert.doesNotMatch(result.stdout, /ok 200 - /, "the bulk of passing noise should be gone");
});

test("a paste whose cause is absent sends nothing and exits with an observable status", async (context) => {
  const directory = await temporaryDirectory(context);
  const result = ask(["Fix this failing test", "--log", MISSING], directory);
  assert.equal(result.status, 2, "a refusal that only prints is not a control");
  assert.match(result.stdout, /Not enough evidence to answer/);
  assert.match(result.stdout, /Nothing was sent/);
  assert.doesNotMatch(result.stdout, /What gets sent instead of the dump/);
});

test("the refusal names what to supply rather than only reporting a number", async (context) => {
  const directory = await temporaryDirectory(context);
  const result = ask(["Fix this failing test", "--log", MISSING], directory);
  assert.match(result.stdout, /The cause the failure points at .*absent/);
  assert.match(result.stdout, /--autopilot/, "the refusal must state how to proceed anyway");
});

test("autopilot sends the same case and prepends an incomplete-evidence banner", async (context) => {
  const directory = await temporaryDirectory(context);
  const result = ask(["Fix this failing test", "--log", MISSING, "--autopilot"], directory);
  assert.equal(result.status, 0, "autopilot proceeds rather than refusing");
  assert.match(result.stdout, /Autopilot: sending with caution/);
  assert.match(result.stdout, /\[CONTEXT OVERFLOW - INCOMPLETE EVIDENCE\]/);
  assert.match(result.stdout, /Do not assert a root cause that depends on evidence listed above as absent/);
});

test("the banner travels inside the prompt, not merely in the terminal output", async (context) => {
  const directory = await temporaryDirectory(context);
  const result = ask(["Fix this failing test", "--log", MISSING, "--autopilot", "--json"], directory);
  assert.equal(result.status, 0);
  const payload = JSON.parse(result.stdout) as { sent: boolean; prompt: string | null; enforcement: string };
  assert.equal(payload.sent, true);
  assert.equal(payload.enforcement, "blocking", "autopilot overrides the outcome, never the finding");
  assert.ok(payload.prompt !== null);
  assert.ok(payload.prompt.startsWith("[CONTEXT OVERFLOW - INCOMPLETE EVIDENCE]"));
  assert.match(payload.prompt, /Say what is missing instead of inferring it/);
});

test("a refused ask reports no prompt at all in JSON", async (context) => {
  const directory = await temporaryDirectory(context);
  const result = ask(["Fix this failing test", "--log", MISSING, "--json"], directory);
  assert.equal(result.status, 2);
  const payload = JSON.parse(result.stdout) as { sent: boolean; prompt: string | null };
  assert.equal(payload.sent, false);
  assert.equal(payload.prompt, null, "a refusal must not leak a ready-to-send prompt");
});

test("a complete paste carries no incomplete-evidence banner", async (context) => {
  const directory = await temporaryDirectory(context);
  const result = ask(["Fix this failing test", "--log", COMPLETE, "--json"], directory);
  const payload = JSON.parse(result.stdout) as { prompt: string | null };
  assert.ok(payload.prompt !== null);
  assert.doesNotMatch(payload.prompt, /INCOMPLETE EVIDENCE/);
});

test("v1 behavior freeze: ask gates on validated prepared evidence", async (context) => {
  const directory = await temporaryDirectory(context);
  const result = ask(["Fix this failing test", "--log", COMPLETE, "--json"], directory);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout) as {
    gate: {
      method: string;
      inputs: { integrity: string; readiness: string };
      sufficiency: { method: string };
    };
    sufficiencyV2: {
      mode: string;
      enforcementAuthority: string;
      raw: { phase: string };
      prepared: { phase: string } | null;
      delta: { criteria: unknown[] } | null;
    };
  };
  assert.equal(payload.gate.method, "evidence-gate-v1");
  assert.equal(payload.gate.inputs.integrity, "validated");
  assert.equal(payload.gate.inputs.readiness, "needs-evidence");
  assert.equal(payload.gate.sufficiency.method, "evidence-sufficiency-v1");
  assert.equal(payload.sufficiencyV2.mode, "shadow");
  assert.equal(payload.sufficiencyV2.enforcementAuthority, "v1");
  assert.equal(payload.sufficiencyV2.raw.phase, "raw");
  assert.equal(payload.sufficiencyV2.prepared?.phase, "prepared");
  assert.equal(payload.sufficiencyV2.delta?.criteria.length, 10);
});

test("ask reads a pasted log from stdin, which is how it is actually used", async (context) => {
  const directory = await temporaryDirectory(context);
  const { readFile } = await import("node:fs/promises");
  const content = await readFile(MISSING, "utf8");
  const result = runCli(["ask", "Fix this failing test", "--store", directory], undefined, content);
  assert.equal(result.status, 2);
  assert.match(result.stdout, /Not enough evidence to answer/);
});

test("ask requires the question the developer would have typed", () => {
  const result = runCli(["ask", "--log", COMPLETE]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires the question/);
});

test("ask is documented in help", () => {
  const result = runCli(["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /context-overflow ask "<your question>"/);
  assert.match(result.stdout, /--autopilot sends anyway/);
});
