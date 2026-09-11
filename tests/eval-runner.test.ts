import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import {
  EvaluationError, EvaluationOptionsSchema, EvaluationTransportError, runEvaluation, unavailableUsage,
} from "@context-overflow/eval";
import type { EvaluationMeasurement, EvaluationTransport, LiveScope } from "@context-overflow/eval";
import { EvaluationBudget, checkConsent, consentFingerprint } from "../packages/eval/dist/budget.js";
import { FileSystemStore } from "@context-overflow/retrieval";

const model = "simulated-test-model";
const answer = JSON.stringify({
  status: "diagnosed", cause: "value-mismatch",
  citations: [{ sourceId: "tests", quote: "delimiter mismatch: expected '.'; actual ','", occurrence: 1 }],
  missingEvidence: [],
});

function measurement(text = answer): EvaluationMeasurement {
  return {
    text, effectiveModel: model, providerInferenceMs: 1,
    usage: { status: "measured", inputTokens: 123, outputTokens: 12, cacheReadTokens: null, cacheWriteTokens: null, reason: null },
  };
}

async function setup(context: TestContext, ids = ["unit-mismatch"], repeatCount = 1, maxCalls = ids.length * repeatCount * 2) {
  const directory = await mkdtemp(join(tmpdir(), "context-eval-runner-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const input = { model, fixtureIds: ids, repeatCount, maxCalls };
  const offline = await runEvaluation(input, directory);
  const simulatedScope: LiveScope = { ...offline.report.scope, executionKind: "simulated-test" };
  const options = { ...input, mode: "simulated-test", consent: consentFingerprint(simulatedScope) };
  return { directory, offline, simulatedScope, options };
}

test("simulation proves same isolated per-side inputs/order/settings/repeats, never claims live quality/usage, and restarts do not resend", async (context) => {
  const fixture = await setup(context, ["unit-mismatch"], 2);
  const seen: string[] = [];
  const transport: EvaluationTransport = {
    kind: "simulated-test", model,
    async run(prompt) { seen.push(await prompt()); return measurement(); },
  };
  const first = await runEvaluation(fixture.options, fixture.directory, transport);
  assert.equal(seen.length, 4);
  assert.deepEqual(first.report.attempts.map((attempt) => attempt.side), ["original", "prepared", "prepared", "original"]);
  assert.ok(seen[0]?.includes("ok 50 - routine invoice check 50"));
  assert.ok(!seen[1]?.includes("ok 50 - routine invoice check 50"));
  assert.equal(seen[0], seen[3]);
  assert.equal(seen[1], seen[2]);
  assert.ok(first.report.attempts.every((attempt) => attempt.score?.rootCauseCorrect));
  assert.ok(first.report.attempts.every((attempt) => attempt.effectiveModel === attempt.configuredModel));
  assert.equal(first.report.aggregate.countedAttempts, 4);
  assert.equal(first.report.aggregate.newlyRequestedPrompts, 4);
  assert.equal(first.report.aggregate.measuredRootCause, null);
  assert.equal(first.report.aggregate.noRegression, "simulated-only");
  assert.ok(first.report.attempts.every((attempt) => attempt.usage.status === "unavailable" && attempt.providerInferenceMs === null));
  const second = await runEvaluation(fixture.options, fixture.directory, transport);
  assert.equal(seen.length, 4, "A restart must not reset the same exact allowance.");
  assert.equal(second.report.aggregate.countedAttempts, 4);
  assert.equal(second.report.aggregate.newlyCountedAttempts, 0);
  assert.equal(second.report.aggregate.newlyRequestedPrompts, 0);
  assert.ok(second.report.attempts.every((attempt) => attempt.origin === "prior-local-attempt"));
  const cancelledReplay = await runEvaluation(fixture.options, fixture.directory, transport, AbortSignal.abort());
  assert.equal(cancelledReplay.report.aggregate.countedAttempts, 4);
  assert.equal(cancelledReplay.report.aggregate.successfulResponses, 4);
  const noTransportReplay = await runEvaluation(fixture.options, fixture.directory);
  assert.equal(noTransportReplay.report.aggregate.countedAttempts, 4);
  assert.equal(noTransportReplay.report.aggregate.successfulResponses, 4);
  assert.equal(seen.length, 4);
  const entries = await readdir(fixture.directory, { recursive: true });
  assert.ok(!entries.some((entry) => entry.includes("review-")), "No real or simulated normal review approval is manufactured by eval.");
  const response = first.report.attempts[0]?.response;
  assert.ok(response);
  const store = await FileSystemStore.open(fixture.directory, { create: false });
  assert.equal(Buffer.from(await store.getBlob(response.handle)).toString(), answer);
});

test("resumed successful attempts require their exact durable answer blobs and independently recomputed scores", async (context) => {
  const fixture = await setup(context);
  let calls = 0;
  const transport: EvaluationTransport = {
    kind: "simulated-test", model, async run(prompt) { calls += 1; await prompt(); return measurement(); },
  };
  const completed = await runEvaluation(fixture.options, fixture.directory, transport);
  assert.equal(calls, 2);
  const response = completed.report.attempts[0]?.response;
  assert.ok(response);
  const blobPath = join(fixture.directory, "blobs", response.hash.slice(7));
  await unlink(blobPath);
  const resumed = await runEvaluation(fixture.options, fixture.directory, transport);
  assert.equal(calls, 2);
  assert.equal(resumed.report.aggregate.countedAttempts, 2);
  assert.equal(resumed.report.aggregate.interrupted, 2);
  assert.equal(resumed.report.aggregate.scoredResponses, 0);
  assert.ok(resumed.report.attempts.every((attempt) => attempt.score === null && attempt.response === null));
});

test("exact consent binds immutable fixtures, model, supported settings, repeats, cap, execution kind and output location", async (context) => {
  const fixture = await setup(context);
  for (const changed of [
    { ...fixture.simulatedScope, model: "another-model" },
    { ...fixture.simulatedScope, repeatCount: 2 },
    { ...fixture.simulatedScope, maxCalls: 3 },
    { ...fixture.simulatedScope, executionKind: "copilot-live" as const },
    { ...fixture.simulatedScope, settings: { ...fixture.simulatedScope.settings, timeoutMs: 130_000 } },
    { ...fixture.simulatedScope, selectedFixtures: ["build-module"] },
    { ...fixture.simulatedScope, outputBinding: `sha256:${"0".repeat(64)}` },
  ]) {
    assert.throws(() => checkConsent(changed, fixture.options.consent), /explicit|exact/i);
  }
  for (const input of [
    { mode: "offline", sources: [{ path: "private.txt" }] },
    { mode: "offline", model: "auto" },
    { maxCalls: 25 }, { maxCalls: 0 }, { repeatCount: 0 }, { repeatCount: 4 },
    { fixtureIds: ["unit-mismatch", "unit-mismatch"] },
  ]) assert.equal(EvaluationOptionsSchema.safeParse(input).success, false);
  assert.throws(() => checkConsent({ ...fixture.simulatedScope, maxCalls: null }, undefined), /explicit/i);
  const tooSmall = { ...fixture.simulatedScope, maxCalls: 1 };
  assert.throws(() => checkConsent(tooSmall, consentFingerprint(tooSmall)), /exceeds/);
  let calls = 0;
  const transport: EvaluationTransport = {
    kind: "simulated-test", model, async run() { calls += 1; return measurement(); },
  };
  await assert.rejects(runEvaluation({ ...fixture.options, fixtureIds: ["not-a-bundled-fixture"] }, fixture.directory, transport), /bundled fixture/);
  await assert.rejects(runEvaluation({ ...fixture.options, mode: "live" }, fixture.directory, transport), /kind\/model differs/);
  await assert.rejects(runEvaluation({ ...fixture.options, mode: "offline" }, fixture.directory, transport), /offline evaluation cannot/i);
  assert.equal(calls, 0);
});

test("unconfigured provider reports unavailable/null, and auth/preflight failures consume a conservative slot without retries", async (context) => {
  const fixture = await setup(context);
  const unavailable = await runEvaluation({
    ...fixture.options, mode: "live", consent: fixture.offline.report.consentFingerprint,
  }, fixture.directory);
  assert.equal(unavailable.report.aggregate.countedAttempts, 0);
  assert.equal(unavailable.report.aggregate.unavailable, 2);
  assert.equal(unavailable.report.aggregate.noRegression, "unavailable");
  assert.ok(unavailable.report.attempts.every((attempt) => attempt.score === null && attempt.usage.inputTokens === null));
  let calls = 0;
  const transport: EvaluationTransport = {
    kind: "simulated-test", model,
    async run() { calls += 1; throw new EvaluationTransportError("provider-auth", "Synthetic unavailable auth; no credentials were accessed."); },
  };
  const failed = await runEvaluation(fixture.options, fixture.directory, transport);
  assert.equal(calls, 1);
  assert.equal(failed.report.attempts[0]?.outcome, "unavailable");
  assert.equal(failed.report.attempts[0]?.countedAgainstCap, true);
  assert.equal(failed.report.attempts[0]?.promptRequested, false);
  assert.equal(failed.report.attempts[1]?.outcome, "skipped");
  assert.equal(failed.report.aggregate.scoredResponses, 0);
});

test("late cancellation keeps the possibly sent call counted but never creates a successful scored trial", async (context) => {
  const fixture = await setup(context);
  const controller = new AbortController();
  let calls = 0;
  const transport: EvaluationTransport = {
    kind: "simulated-test", model,
    async run(prompt) {
      calls += 1;
      await prompt();
      controller.abort();
      return measurement();
    },
  };
  const result = await runEvaluation(fixture.options, fixture.directory, transport, controller.signal);
  assert.equal(calls, 1);
  assert.equal(result.report.attempts[0]?.outcome, "cancelled");
  assert.equal(result.report.aggregate.countedAttempts, 1);
  assert.equal(result.report.aggregate.newlyRequestedPrompts, 1);
  assert.equal(result.report.attempts[0]?.score, null);
  assert.equal(result.report.attempts[0]?.response, null);
  assert.equal(result.report.attempts[0]?.usage.inputTokens, null);
  const resumed = await runEvaluation(fixture.options, fixture.directory, transport);
  assert.equal(calls, 1);
  assert.equal(resumed.report.aggregate.countedAttempts, 1);
  assert.equal(resumed.report.aggregate.newlyCountedAttempts, 0);
});

test("duplicate prompt callbacks, wrong models and malformed outputs cannot be hidden with retries or fabricated scores", async (context) => {
  for (const behavior of ["duplicate", "model", "malformed"] as const) {
    const fixture = await setup(context);
    let calls = 0;
    const transport: EvaluationTransport = {
      kind: "simulated-test", model,
      async run(prompt) {
        calls += 1;
        await prompt();
        if (behavior === "duplicate") await prompt();
        return behavior === "model" ? { ...measurement(), effectiveModel: "different-model" }
          : measurement(behavior === "malformed" ? "A prose mention of value-mismatch is not a structured diagnosis." : answer);
      },
    };
    const result = await runEvaluation(fixture.options, fixture.directory, transport);
    assert.equal(result.report.aggregate.scoredResponses, 0);
    assert.ok(result.report.attempts.every((attempt) => attempt.score === null));
    assert.equal(calls, behavior === "malformed" ? 2 : 1);
    if (behavior === "malformed") assert.equal(result.report.aggregate.unscoredSuccessfulResponses, 2);
    else assert.equal(result.report.attempts[0]?.outcome, "failed");
  }
});

test("interrupted attempts and corrupted durable reservations fail closed across restart", async (context) => {
  const fixture = await setup(context);
  let calls = 0;
  const transport: EvaluationTransport = {
    kind: "simulated-test", model,
    async run(prompt) { calls += 1; await prompt(); throw new Error("Simulated process loss, not provider text."); },
  };
  await assert.rejects(runEvaluation(fixture.options, fixture.directory, transport), /Simulated process loss/);
  const restarted = await runEvaluation(fixture.options, fixture.directory, transport);
  assert.equal(calls, 1);
  assert.equal(restarted.report.attempts[0]?.outcome, "interrupted");
  assert.equal(restarted.report.aggregate.countedAttempts, 1);
  assert.equal(restarted.report.aggregate.newlyCountedAttempts, 0);
  assert.equal(restarted.report.attempts[0]?.score, null);
  const allowance = join(fixture.directory, `allowance-${fixture.options.consent.slice(7)}`);
  const claim = join(allowance, "attempt-1.json");
  assert.match(await readFile(claim, "utf8"), /conservative-attempt-reservation/);
  await writeFile(claim, "{");
  await assert.rejects(runEvaluation(fixture.options, fixture.directory, transport), /reservation is incomplete/);
  assert.equal(calls, 1);
});

test("budget reservations are atomic, limited to exact eligible slots, and do not authorize guard cases or duplicate sends", async (context) => {
  const fixture = await setup(context);
  const store = await FileSystemStore.open(fixture.directory);
  const budget = await EvaluationBudget.open(store, fixture.simulatedScope, fixture.options.consent);
  const attempt = fixture.offline.report.attempts[0];
  assert.ok(attempt);
  assert.deepEqual((await Promise.all([budget.reserve(attempt), budget.reserve(attempt)])).sort(), [false, true]);
  for (const changed of [
    { ...attempt, order: 3 }, { ...attempt, repetition: 2 }, { ...attempt, fixtureId: "missing-evidence" },
    { ...attempt, configuredModel: "other-model" }, { ...attempt, payloadHash: `sha256:${"0".repeat(64)}` },
  ]) await assert.rejects(budget.reserve(changed), /exact capped synthetic/);
  await budget.markPrompt(attempt);
  await assert.rejects(budget.markPrompt(attempt), /second send/);
  const alteredScope = { ...fixture.simulatedScope, payloads: fixture.simulatedScope.payloads.map((payload) => ({ ...payload, liveEligible: false })) };
  assert.throws(() => checkConsent(alteredScope, consentFingerprint(alteredScope)), EvaluationError);
});

test("pre-cancelled evaluation and evidence guards never start a transport or consume live slots", async (context) => {
  const fixture = await setup(context, ["unit-mismatch", "missing-evidence"], 1, 2);
  let calls = 0;
  const transport: EvaluationTransport = {
    kind: "simulated-test", model, async run() { calls += 1; return { ...measurement(), usage: unavailableUsage("Test only.") }; },
  };
  const result = await runEvaluation(fixture.options, fixture.directory, transport, AbortSignal.abort());
  assert.equal(calls, 0);
  assert.equal(result.report.aggregate.countedAttempts, 0);
  assert.equal(result.report.attempts.length, 4);
  assert.ok(result.report.attempts.every((attempt) => attempt.outcome === "skipped" && attempt.score === null));
  assert.match(result.report.attempts[2]?.reason ?? "", /evidence\/readiness gates/);
});
