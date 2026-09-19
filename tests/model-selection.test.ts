import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  countTokens, DeveloperSignalIdSchema, hashText, ModelFitFactsSchema, utf8EstimateTokenizer,
} from "@context-overflow/core";
import {
  assessModelSelection, CompletedContextSignalsSchema, ModelAdviceProposalSchema,
  ModelSelectionResultSchema,
} from "@context-overflow/model-selection";
import type { ModelAdviceProposal, ModelSelectionRequest } from "@context-overflow/model-selection";

function request(prompt = "Return only the sorted JSON rows.\n\n```json\n[3, 1, 2]\n```\n"): ModelSelectionRequest {
  return {
    schemaVersion: 1,
    promptOrigin: "suggested",
    prompt,
    binding: { promptDigest: hashText(prompt), reviewGeneration: randomUUID(), reviewRevision: 1 },
    completedSignals: {
      method: "developer-signals-v1",
      signals: DeveloperSignalIdSchema.options.map((id) => ({
        id, label: id, status: "not-applicable", finding: "The check completed without an applicable intervention.",
      })),
    },
    gate: { decision: "proceed", readiness: "ready" },
    inputTokens: countTokens(prompt, utf8EstimateTokenizer),
  };
}

function proposal(): ModelAdviceProposal {
  return {
    action: "recommend-model", currentModelId: "fake-current", recommendedModelId: "fake-eligible",
    eligibleModelIds: ["fake-eligible"], reasons: ["Synthetic policy fixture; not a live recommendation."],
  };
}

test("model selection requires all seven completed CQ checks exactly once, without adding an eighth signal", () => {
  const complete = request().completedSignals;
  assert.equal(CompletedContextSignalsSchema.safeParse(complete).success, true);
  assert.equal(CompletedContextSignalsSchema.safeParse({ ...complete, signals: complete.signals.slice(0, 6) }).success, false);
  assert.equal(CompletedContextSignalsSchema.safeParse({ ...complete, signals: [...complete.signals, complete.signals[0]] }).success, false);
  assert.equal(CompletedContextSignalsSchema.safeParse({ ...complete, signals: complete.signals.map(() => complete.signals[0]) }).success, false);
  assert.equal(CompletedContextSignalsSchema.safeParse({ ...complete, signals: [...complete.signals].reverse() }).success, false);
  assert.equal(DeveloperSignalIdSchema.options.length, 7);
  assert.equal(ModelFitFactsSchema.safeParse({
    method: "model-fit-facts-v1", exactOperation: true, boundedRoutine: false, reasoningIntensive: false,
    eligibleModelIds: ["fake-eligible"], automaticRouting: false,
  }).success, false, "Legacy model facts must not silently become a selection contract.");
});

test("selection binds exact Unicode/CRLF prompt bytes and preserves input token estimate provenance", async () => {
  const input = request("Inspect café 👩‍💻\r\n\r\nERROR: λ\r\n");
  const before = structuredClone(input);
  const result = await assessModelSelection(input, { selector: {
    async select(snapshot, signal) {
      assert.equal(snapshot.prompt, input.prompt);
      assert.equal(snapshot.completedSignals.signals.length, 7);
      assert.equal(Object.isFrozen(snapshot), true);
      assert.equal(Object.isFrozen(snapshot.completedSignals.signals), true);
      assert.equal(Object.isFrozen(snapshot.binding), true);
      assert.equal(signal.aborted, false);
      return proposal();
    },
  } });
  assert.equal(result.action, "recommend-model");
  assert.deepEqual(result.binding, input.binding);
  assert.deepEqual(result.inputTokens, input.inputTokens);
  assert.equal(result.inputTokens.count, Math.ceil(Buffer.byteLength(input.prompt) / 4));
  assert.equal(result.inputTokens.tokenizer.method, "estimate");
  assert.equal(result.automaticRouting, false);
  assert.equal("prompt" in result, false, "Advice must not duplicate the source/prompt text.");
  assert.deepEqual(input, before);
});

test("invalid upstream completion or prompt digest never reaches the selector", async () => {
  let calls = 0;
  const selector = { async select() { calls++; return proposal(); } };
  const incomplete = request();
  incomplete.completedSignals.signals.pop();
  await assert.rejects(assessModelSelection(incomplete, { selector }));
  const changed = request();
  changed.prompt += "changed";
  await assert.rejects(assessModelSelection(changed, { selector }), /exact prompt/);
  assert.equal(calls, 0);
});

test("model advice depends only on the resultant prompt, never the evidence gate", async () => {
  for (const gate of [
    { decision: "gather-more-evidence", readiness: "ready" },
    { decision: "proceed", readiness: "needs-evidence" },
    { decision: "gather-more-evidence", readiness: "blocked" },
    { decision: "proceed", readiness: "ready" },
  ] as const) {
    const input = { ...request(), gate };
    const result = await assessModelSelection(input, { selector: { async select() { return proposal(); } } });
    assert.equal(result.action, "recommend-model");
    assert.equal(result.recommendedModelId, "fake-eligible");
    assert.equal(result.currentModelId, "fake-current");
    assert.deepEqual(input.gate, gate);
  }
});

test("malformed or unlisted recommendations are unavailable, not trusted model claims", async () => {
  for (const invalid of [
    { ...proposal(), recommendedModelId: "invented" },
    { ...proposal(), currentModelId: null },
    { ...proposal(), recommendedModelId: "fake-current", eligibleModelIds: ["fake-current"] },
    { ...proposal(), automaticRouting: true },
    { ...proposal(), prompt: "rewrite" },
    { ...proposal(), eligibleModelIds: ["fake-eligible", "fake-eligible"] },
    { ...proposal(), reasons: ["x".repeat(513)] },
  ]) {
    assert.equal(ModelAdviceProposalSchema.safeParse(invalid).success, false);
    const result = await assessModelSelection(request(), { selector: { async select() { return invalid; } } });
    assert.equal(result.status, "unavailable");
    assert.equal(result.currentModelId, null);
    assert.equal(result.recommendedModelId, null);
    assert.deepEqual(result.eligibleModelIds, []);
  }
});

test("selector failure is bounded and redacts adapter exception details", async () => {
  const input = request();
  input.gate.decision = "gather-more-evidence";
  const result = await assessModelSelection(input, { selector: {
    async select() { throw new Error("PRIVATE_PROMPT C:\\private\\case account@example.invalid"); },
  } });
  assert.equal(result.status, "unavailable");
  assert.equal(result.action, "keep-current");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_PROMPT|private|account@example/);
});

test("timed-out selectors receive cancellation and late results cannot replace the fallback", async () => {
  let seenSignal: AbortSignal | undefined;
  let resolveLate!: (value: unknown) => void;
  const result = await assessModelSelection(request(), {
    deadlineMs: 10,
    selector: { async select(_input, signal) {
      seenSignal = signal;
      return new Promise((resolve) => { resolveLate = resolve; });
    } },
  });
  assert.equal(result.status, "unavailable");
  assert.equal(seenSignal?.aborted, true);
  resolveLate(proposal());
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(result.status, "unavailable");
});

test("an adapter cannot mutate the request or inject an alternate result binding", async () => {
  const input = request();
  const before = structuredClone(input);
  const result = await assessModelSelection(input, { selector: {
    async select(snapshot) {
      (snapshot as ModelSelectionRequest).prompt = "replacement";
      return proposal();
    },
  } });
  assert.equal(result.status, "unavailable");
  assert.deepEqual(input, before);
  assert.equal(ModelSelectionResultSchema.safeParse({ ...result, automaticRouting: true }).success, false);
  assert.equal(ModelSelectionResultSchema.safeParse({ ...result, currentModelId: "unverified" }).success, false);
});

test("model-selection domain and advisory use case remain independent of host SDK and sending", async () => {
  const manifest = JSON.parse(await readFile(new URL("../packages/model-selection/package.json", import.meta.url), "utf8")) as {
    dependencies: Record<string, string>;
  };
  assert.deepEqual(Object.keys(manifest.dependencies).sort(), ["@context-overflow/core", "zod"]);
  for (const path of ["domain/contracts.ts", "domain/task-fit.ts", "domain/capability-policy.ts", "domain/default-policy.ts",
    "domain/model-review.ts", "ports/model-selector.ts", "ports/customer-model.ts", "application/assess-model-selection.ts"]) {
    const source = await readFile(new URL(`../packages/model-selection/src/${path}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /from\s+["'](?:node:|@github\/|@context-overflow\/(?:plugin|review)|react|.*adapters\/)/);
    assert.doesNotMatch(source, /process\.env|\.switchTo\(|\.setModel\(|\.send\(/);
  }
});