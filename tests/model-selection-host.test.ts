import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { countTokens, DeveloperSignalIdSchema, hashText, utf8EstimateTokenizer } from "@context-overflow/core";
import {
  CapabilityPolicySchema, HostModelSnapshotSchema, ModelReviewViewSchema, ModelSelectionRequestSchema,
  type CapabilityPolicy, type CustomerModelPort, type ModelSelectionRequest,
} from "@context-overflow/model-selection";
import {
  createCustomerModelAdapter, parseSessionModelCatalog, type JoinedModelSession,
} from "../apps/plugin/dist/customer-model.js";
import { createModelReviewController } from "../apps/plugin/dist/model-review.js";

type ModelApi = Required<NonNullable<JoinedModelSession["rpc"]["model"]>>;
type SwitchInput = Parameters<ModelApi["switchTo"]>[0];
const routinePrompt = "Write a commit message for this change.";

function request(prompt = routinePrompt): ModelSelectionRequest {
  return ModelSelectionRequestSchema.parse({
    schemaVersion: 1, promptOrigin: "suggested", prompt,
    binding: { promptDigest: hashText(prompt), reviewGeneration: randomUUID(), reviewRevision: 1 },
    completedSignals: {
      method: "developer-signals-v1",
      signals: DeveloperSignalIdSchema.options.map((id) => ({
        id, label: id, status: "not-applicable", finding: "Context check completed without intervention.",
      })),
    },
    gate: { decision: "proceed", readiness: "ready" },
    inputTokens: countTokens(prompt, utf8EstimateTokenizer),
  });
}

function policy(): CapabilityPolicy {
  return CapabilityPolicySchema.parse({
    version: "synthetic-host-policy-v1",
    entries: [
      { modelId: "current", categories: ["deeper-reasoning"], metadataConfidence: "reliable", contextWindowTokens: 100_000 },
      { modelId: "fast", categories: ["fast"], metadataConfidence: "reliable", contextWindowTokens: 100_000 },
    ],
  });
}

function roster(): unknown[] {
  return [
    { id: "current", name: "Current display name" },
    { modelId: "fast", name: "Fast display name" },
    { id: "external/provider:uncurated-v9", name: "Unknown host model", provider: "external", priceCategory: "fast" },
    { id: "disabled/provider:large", name: "Disabled model", disabled: true, provider: "external" },
  ];
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function hostFixture(deadlineMs = 1_000) {
  const state: { current: unknown; catalog: unknown } = { current: { modelId: "current" }, catalog: { list: roster() } };
  const events: string[] = [];
  const switches: SwitchInput[] = [];
  const hooks: ModelApi = {
    async getCurrent() { return state.current; },
    async list() { return state.catalog; },
    async switchTo(input) { state.current = { modelId: input.modelId }; return state.current; },
  };
  const api: ModelApi = {
    async getCurrent() { events.push("getCurrent"); return hooks.getCurrent(); },
    async list() { events.push("list"); return hooks.list(); },
    async switchTo(input) { events.push("switchTo"); switches.push(structuredClone(input)); return hooks.switchTo(input); },
  };
  const session: JoinedModelSession = { sessionId: randomUUID(), rpc: { model: api } };
  const host = createCustomerModelAdapter(session, deadlineMs);
  return { state, events, switches, hooks, api, session, host };
}

function reviewFixture() {
  const fixture = hostFixture();
  const input = request();
  const controller = createModelReviewController({ host: fixture.host, policy: policy(), async context() {
    fixture.events.push("context");
    return structuredClone(input);
  } });
  return { ...fixture, input, controller };
}

test("host catalog keeps every provider ID, uncurated model, order, and disabled entry", () => {
  const raw = roster();
  const before = structuredClone(raw);
  assert.deepEqual(parseSessionModelCatalog({ list: raw }), [
    { id: "current", name: "Current display name", enabled: true },
    { id: "fast", name: "Fast display name", enabled: true },
    { id: "external/provider:uncurated-v9", name: "Unknown host model", enabled: true },
    { id: "disabled/provider:large", name: "Disabled model", enabled: false },
  ]);
  assert.deepEqual(raw, before);
  assert.deepEqual(parseSessionModelCatalog({ list: [] }), []);
});

test("model review observers receive the exact assessed and decided views", async () => {
  const fixture = hostFixture();
  const input = request();
  const assessed: unknown[] = [];
  const decided: Array<{ view: unknown; choice: string }> = [];
  const controller = createModelReviewController({
    host: fixture.host,
    policy: policy(),
    async context() { return structuredClone(input); },
    observer: {
      assessed(view) { assessed.push(structuredClone(view)); },
      decided(view, choice) { decided.push({ view: structuredClone(view), choice }); },
    },
  });
  const advice = await controller.refresh({});
  assert.deepEqual(assessed, [advice]);
  const rejected = await controller.decide({}, { adviceId: advice.adviceId, choice: "reject" });
  assert.deepEqual(decided, [{ view: rejected, choice: "reject" }]);
});

test("host catalog accepts id/modelId aliases and equal aliases, never display-name identity", () => {
  assert.deepEqual(parseSessionModelCatalog({ list: [
    { id: "by-id" }, { modelId: "by-modelId", name: "" },
    { id: "same", modelId: "same", name: "Not the identity" },
    { id: "x".repeat(256) },
  ] }), [
    { id: "by-id", name: "by-id", enabled: true },
    { id: "by-modelId", name: "by-modelId", enabled: true },
    { id: "same", name: "Not the identity", enabled: true },
    { id: "x".repeat(256), name: "x".repeat(256), enabled: true },
  ]);
  for (const flag of ["enabled", "isEnabled", "disabled", "isDisabled"]) {
    for (const disabled of [false, true]) {
      const value = flag === "enabled" || flag === "isEnabled" ? !disabled : disabled;
      assert.equal(parseSessionModelCatalog({ list: [{ id: "flagged", [flag]: value }] })[0]?.enabled, !disabled);
    }
  }
  assert.equal(parseSessionModelCatalog({ list: [{ id: "conflicting-flags", enabled: true, isDisabled: true }] })[0]?.enabled, false);
});

test("host catalog rejects malformed, name-only, ambiguous, duplicate, and oversized metadata", () => {
  const invalid: unknown[] = [
    undefined, null, [], {}, { models: roster() }, { list: {} },
    ...[null, [], "model", 1, { name: "fast" }, { provider: "fast" }, { id: "" },
      { id: "two words" }, { modelId: " fast" }, { id: 123 }, { modelId: false },
      { id: "a", modelId: "b" }, { id: "a", modelId: null }, { id: null, modelId: "a" },
      { id: "x".repeat(257) }, { modelId: "x".repeat(257) }, { id: "a", name: "n".repeat(513) },
    ].map((entry) => ({ list: [entry] })),
    ...["enabled", "disabled", "isEnabled", "isDisabled"].flatMap((flag) =>
      ["false", 0, null, {}].map((value) => ({ list: [{ id: "a", [flag]: value }] }))),
    { list: [{ id: "duplicate" }, { modelId: "duplicate" }] },
  ];
  for (const value of invalid) assert.throws(() => parseSessionModelCatalog(value), JSON.stringify(value));
});

test("host roster allows more than 256 entries through the inclusive 10,000 bound", async () => {
  const fixture = hostFixture();
  for (const length of [257, 10_000]) {
    const list = Array.from({ length }, (_, i) => ({ modelId: `provider/model-${i}`, disabled: i % 2 === 0 }));
    const parsed = parseSessionModelCatalog({ list });
    assert.equal(parsed.length, length);
    assert.equal(parsed.at(-1)?.id, `provider/model-${length - 1}`);
    fixture.state.catalog = { list };
    assert.deepEqual((await fixture.host.read(new AbortController().signal)).models, parsed);
  }
  const oversized = { list: Array.from({ length: 10_001 }, (_, i) => ({ id: `model-${i}` })) };
  assert.throws(() => parseSessionModelCatalog(oversized), /bound/);
  fixture.state.catalog = oversized;
  const snapshot = await fixture.host.read(new AbortController().signal);
  assert.equal(snapshot.catalogStatus, "unavailable");
  assert.deepEqual(snapshot.models, []);
  assert.equal(snapshot.currentModelId, "current");
});

test("host metadata reads only getCurrent/list and fingerprints the full independent snapshot", async () => {
  const fixture = hostFixture();
  const signal = new AbortController().signal;
  const snapshot = await fixture.host.read(signal);
  assert.deepEqual(fixture.events.sort(), ["getCurrent", "list"]);
  assert.deepEqual(fixture.switches, []);
  assert.deepEqual(Object.keys(fixture.host).sort(), ["acceptSuggestion", "read"], "The port exposes no send operation.");
  assert.equal(HostModelSnapshotSchema.safeParse(snapshot).success, true);
  const { fingerprint, ...metadata } = snapshot;
  assert.equal(fingerprint, hashText(JSON.stringify(metadata)));
  assert.equal((await fixture.host.read(signal)).fingerprint, fingerprint);
});

test("unknown current and unavailable roster stay independent without price-category substitution", async () => {
  for (const failure of ["current", "list", "both", "price-categories", "name-only-current"] as const) {
    const fixture = hostFixture();
    if (failure === "current" || failure === "both") fixture.hooks.getCurrent = async () => { throw new Error("PRIVATE_PROVIDER_ERROR"); };
    if (failure === "list" || failure === "both") fixture.hooks.list = async () => { throw new Error("PRIVATE_PROVIDER_ERROR"); };
    if (failure === "price-categories") fixture.state.catalog = { priceCategories: [{ id: "fast" }], models: roster() };
    if (failure === "name-only-current") fixture.state.current = { name: "current", id: "current" };
    const snapshot = await fixture.host.read(new AbortController().signal);
    const knownCurrent = failure === "list" || failure === "price-categories";
    const knownCatalog = failure === "current" || failure === "name-only-current";
    assert.equal(snapshot.currentModelId, knownCurrent ? "current" : null, failure);
    assert.equal(snapshot.catalogStatus, knownCatalog ? "available" : "unavailable", failure);
    assert.deepEqual(snapshot.models, knownCatalog ? parseSessionModelCatalog({ list: roster() }) : [], failure);
    assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_PROVIDER_ERROR/);
    assert.equal(fixture.switches.length, 0);
  }
  const unsupported = createCustomerModelAdapter({ sessionId: "unsupported", rpc: {} });
  const snapshot = await unsupported.read(new AbortController().signal);
  assert.equal(snapshot.currentModelId, null);
  assert.equal(snapshot.catalogStatus, "unavailable");
  assert.deepEqual(snapshot.models, []);
  await assert.rejects(unsupported.acceptSuggestion("fast", snapshot, new AbortController().signal), /does not support/);
});

test("host accept rereads metadata, switches using the exact RPC flags, and confirms with getCurrent", async () => {
  const fixture = hostFixture();
  const signal = new AbortController().signal;
  const expected = await fixture.host.read(signal);
  fixture.events.length = 0;
  assert.deepEqual(await fixture.host.acceptSuggestion("fast", expected, signal), { confirmed: true, currentModelId: "fast" });
  assert.deepEqual(fixture.switches, [{ modelId: "fast", requireAvailable: true, runCompactionPreflight: true }]);
  assert.deepEqual(fixture.events.slice(0, 2).sort(), ["getCurrent", "list"]);
  assert.deepEqual(fixture.events.slice(2), ["switchTo", "getCurrent"]);
});

test("host accept refuses changed fingerprints/session, unavailable targets, and disabled entries", async () => {
  for (const change of ["current", "rename", "add", "remove", "disable", "unknown-current", "unavailable", "fingerprint", "session", "unlisted", "already-disabled"] as const) {
    const fixture = hostFixture();
    const signal = new AbortController().signal;
    const expected = await fixture.host.read(signal);
    let target = "fast";
    if (change === "current") fixture.state.current = { modelId: "other" };
    if (change === "unknown-current") fixture.state.current = null;
    if (change === "unavailable") fixture.state.catalog = {};
    if (change === "rename") fixture.state.catalog = { list: [{ id: "current" }, { id: "fast", name: "Renamed" }] };
    if (change === "add") fixture.state.catalog = { list: [...roster(), { id: "added" }] };
    if (change === "remove") fixture.state.catalog = { list: [{ id: "current" }] };
    if (change === "disable") fixture.state.catalog = { list: [{ id: "current" }, { id: "fast", enabled: false }] };
    if (change === "fingerprint") expected.fingerprint = hashText("stale metadata");
    if (change === "session") expected.sessionId = "another-session";
    if (change === "unlisted") target = "invented";
    if (change === "already-disabled") target = "disabled/provider:large";
    await assert.rejects(fixture.host.acceptSuggestion(target, expected, signal), /changed/, change);
    assert.equal(fixture.switches.length, 0, change);
  }
});

test("queued, confirmation-required, malformed and wrong-model switch results stay unconfirmed without retry", async () => {
  for (const response of [
    { modelId: "fast", deferred: true }, { modelId: "fast", confirmation: { required: true } },
    { modelId: "fast", confirmation: null }, { modelId: "wrong" }, { id: "fast" }, null,
  ]) {
    const fixture = hostFixture();
    const signal = new AbortController().signal;
    const expected = await fixture.host.read(signal);
    fixture.hooks.switchTo = async () => { fixture.state.current = { modelId: "fast" }; return response; };
    assert.deepEqual(await fixture.host.acceptSuggestion("fast", expected, signal), { confirmed: false, currentModelId: "fast" });
    const eventsBeforeRetry = [...fixture.events];
    await assert.rejects(fixture.host.acceptSuggestion("fast", expected, signal), /unconfirmed.*no automatic retry/);
    assert.deepEqual(fixture.events, eventsBeforeRetry);
    assert.equal(fixture.switches.length, 1);
  }
  for (const observed of [{ modelId: "current" }, { modelId: "wrong" }, { name: "fast" }, null]) {
    const fixture = hostFixture();
    const signal = new AbortController().signal;
    const expected = await fixture.host.read(signal);
    fixture.hooks.switchTo = async () => { fixture.state.current = observed; return { modelId: "fast" }; };
    const outcome = await fixture.host.acceptSuggestion("fast", expected, signal);
    assert.equal(outcome.confirmed, false);
    assert.equal(outcome.currentModelId, observed && "modelId" in observed ? observed.modelId : null);
    await assert.rejects(fixture.host.acceptSuggestion("fast", expected, signal), /no automatic retry/);
    assert.equal(fixture.switches.length, 1);
  }
});

test("host timeouts and failures are bounded; a late switch cannot enable a blind retry", { timeout: 5_000 }, async () => {
  for (const phase of ["switch-timeout", "confirmation-timeout", "switch-error", "confirmation-error"] as const) {
    const fixture = hostFixture(15);
    const signal = new AbortController().signal;
    const expected = await fixture.host.read(signal);
    const late = deferred<unknown>();
    fixture.hooks.switchTo = async () => {
      if (phase === "switch-timeout") return late.promise;
      if (phase === "switch-error") throw new Error("PRIVATE_SWITCH_ERROR");
      fixture.hooks.getCurrent = async () => {
        if (phase === "confirmation-timeout") return late.promise;
        throw new Error("PRIVATE_CONFIRM_ERROR");
      };
      return { modelId: "fast" };
    };
    const outcome = await fixture.host.acceptSuggestion("fast", expected, signal);
    assert.deepEqual(outcome, { confirmed: false, currentModelId: null }, phase);
    late.resolve({ modelId: "fast" });
    await assert.rejects(fixture.host.acceptSuggestion("fast", expected, signal), /no automatic retry/);
    assert.deepEqual(outcome, { confirmed: false, currentModelId: null });
    assert.equal(fixture.switches.length, 1, phase);
  }
  for (const phase of ["getCurrent", "list"] as const) {
    const fixture = hostFixture(15);
    const late = deferred<unknown>();
    fixture.hooks[phase] = async () => late.promise;
    const snapshot = await fixture.host.read(new AbortController().signal);
    assert.equal(snapshot.currentModelId, phase === "getCurrent" ? null : "current");
    assert.equal(snapshot.catalogStatus, phase === "list" ? "unavailable" : "available");
    late.resolve(phase === "list" ? { list: roster() } : { modelId: "current" });
    assert.equal(fixture.switches.length, 0);
  }
});

test("host cancellation before switch never invokes mutation, including during metadata revalidation", async () => {
  for (const duringRead of [false, true]) {
    const fixture = hostFixture();
    const expected = await fixture.host.read(new AbortController().signal);
    const cancellation = new AbortController();
    if (duringRead) fixture.hooks.list = async () => { cancellation.abort(); return fixture.state.catalog; };
    else cancellation.abort();
    await assert.rejects(fixture.host.acceptSuggestion("fast", expected, cancellation.signal));
    assert.equal(fixture.switches.length, 0);
  }
});

test("controller refresh binds the exact seven-signal request, exposes all roster and estimated tokens after context verification", async () => {
  const fixture = reviewFixture();
  const before = structuredClone(fixture.input);
  const view = await fixture.controller.refresh({ review: "active" });
  assert.equal(ModelReviewViewSchema.safeParse(view).success, true);
  assert.match(view.adviceId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.deepEqual(fixture.input.completedSignals.signals.map(({ id }) => id), ["CQ-01", "CQ-02", "CQ-03", "CQ-04", "CQ-05", "CQ-06", "CQ-07"]);
  assert.deepEqual(view.result.binding, fixture.input.binding);
  assert.equal(view.result.binding.promptDigest, hashText(routinePrompt));
  assert.deepEqual(view.result.inputTokens, countTokens(routinePrompt, utf8EstimateTokenizer));
  assert.equal(view.result.inputTokens.tokenizer.method, "estimate");
  assert.equal(view.result.inputTokens.count, Math.ceil(Buffer.byteLength(routinePrompt) / 4));
  assert.equal(view.result.action, "recommend-model");
  assert.equal(view.result.status, "ready");
  assert.equal(view.result.currentModelId, "current");
  assert.equal(view.result.recommendedModelId, "fast");
  assert.deepEqual(view.result.eligibleModelIds, ["fast"]);
  assert.equal(view.facts.find(({ id }) => id === "MF-02")?.detected, true);
  assert.equal(view.currentContextWindowTokens, 100_000);
  assert.equal(view.policyVersion, "synthetic-host-policy-v1");
  assert.deepEqual(view.availableModels, parseSessionModelCatalog({ list: roster() }));
  assert.equal(view.observedCurrentModelId, "current");
  assert.equal(view.catalogStatus, "available");
  assert.equal(view.canAccept, true);
  assert.equal(view.decision, "pending");
  assert.equal(view.result.automaticRouting, false);
  assert.equal("prompt" in view.result, false);
  assert.equal(fixture.events[0], "context");
  assert.equal(fixture.events.at(-1), "context");
  assert.equal(fixture.events.filter((event) => event === "context").length, 2);
  assert.deepEqual(fixture.input, before);
  assert.equal(fixture.switches.length, 0);
});

test("controller rejects incomplete/reordered/extra signals, hostile request fields and wrong prompt digests", async () => {
  for (const kind of ["missing", "duplicate", "reordered", "extra-signal", "extra-field", "digest"] as const) {
    const fixture = reviewFixture();
    const signals = fixture.input.completedSignals.signals;
    if (kind === "missing") signals.pop();
    if (kind === "duplicate") signals[1] = { ...signals[0]! };
    if (kind === "reordered") signals.reverse();
    if (kind === "extra-signal") signals.push({ ...signals[0]! });
    if (kind === "extra-field") Object.assign(fixture.input, { modelId: "attacker", automaticRouting: true });
    if (kind === "digest") fixture.input.prompt += " changed";
    await assert.rejects(fixture.controller.refresh({}));
    if (kind !== "digest") assert.deepEqual(fixture.events, ["context"], "Invalid contracts must fail before host discovery.");
    assert.equal(fixture.switches.length, 0);
  }
});

test("controller reject records a decision without switching; accept confirms once and neither sends", async () => {
  for (const choice of ["reject", "accept"] as const) {
    const fixture = reviewFixture();
    const view = await fixture.controller.refresh({});
    const result = await fixture.controller.decide({}, { adviceId: view.adviceId, choice });
    assert.equal(result.decision, choice === "accept" ? "accepted" : "rejected");
    assert.equal(result.canAccept, false);
    assert.equal(result.observedCurrentModelId, choice === "accept" ? "fast" : "current");
    assert.equal(fixture.switches.length, choice === "accept" ? 1 : 0);
    assert.match(result.message, choice === "accept" ? /confirmed.*not been sent/i : /did not change.*send/i);
    assert.equal(result.result.automaticRouting, false);
    assert.deepEqual(Object.keys(fixture.host).sort(), ["acceptSuggestion", "read"], "No send capability is supplied to the controller.");
    await assert.rejects(fixture.controller.decide({}, { adviceId: view.adviceId, choice }), /stale|already decided/);
    assert.equal(fixture.switches.length, choice === "accept" ? 1 : 0);
    assert.equal(view.decision, "pending", "Returned views are detached from controller state.");
  }
});

test("controller refuses stale prompts, review revisions/generations and advice IDs before switching", async () => {
  for (const change of ["prompt", "revision", "generation", "signals", "tokens", "adviceId", "new-review"] as const) {
    const fixture = reviewFixture();
    const view = await fixture.controller.refresh({});
    if (change === "prompt") {
      fixture.input.prompt += " Use one sentence.";
      fixture.input.binding.promptDigest = hashText(fixture.input.prompt);
      fixture.input.inputTokens = countTokens(fixture.input.prompt, utf8EstimateTokenizer);
    }
    if (change === "revision") fixture.input.binding.reviewRevision++;
    if (change === "generation") fixture.input.binding.reviewGeneration = randomUUID();
    if (change === "signals") fixture.input.completedSignals.signals[0]!.finding = "Evidence changed.";
    if (change === "tokens") fixture.input.inputTokens.count++;
    if (change === "new-review") assert.notEqual((await fixture.controller.refresh({})).adviceId, view.adviceId);
    await assert.rejects(fixture.controller.decide({}, {
      adviceId: change === "adviceId" ? randomUUID() : view.adviceId, choice: "accept",
    }), /changed|stale/, change);
    assert.equal(fixture.switches.length, 0, change);
  }
});

test("controller does not publish advice if context changes during refresh", async () => {
  const fixture = hostFixture();
  const input = request();
  let reads = 0;
  const controller = createModelReviewController({ host: fixture.host, policy: policy(), async context() {
    if (++reads === 2) input.binding.reviewRevision++;
    return structuredClone(input);
  } });
  await assert.rejects(controller.refresh({}), /review changed/i);
  await assert.rejects(controller.decide({}, { adviceId: randomUUID(), choice: "accept" }), /stale/);
  assert.equal(reads, 2);
  assert.equal(fixture.switches.length, 0);
});

test("controller model advice and acceptance are unaffected by the evidence gate", async () => {
  for (const gate of [
    { decision: "gather-more-evidence", readiness: "ready" },
    { decision: "proceed", readiness: "needs-evidence" },
    { decision: "gather-more-evidence", readiness: "blocked" },
  ] as const) {
    const fixture = reviewFixture();
    fixture.input.gate = gate;
    const view = await fixture.controller.refresh({});
    assert.equal(view.result.action, "recommend-model");
    assert.equal(view.result.recommendedModelId, "fast");
    assert.equal(view.canAccept, true);
    assert.deepEqual(view.availableModels, parseSessionModelCatalog({ list: roster() }));
    const result = await fixture.controller.decide({}, { adviceId: view.adviceId, choice: "accept" });
    assert.equal(result.decision, "accepted");
    assert.equal(fixture.switches.length, 1);
  }
});

test("controller model/catalog changes on accept refuse mutation and cannot be blindly retried", async () => {
  for (const change of ["current", "catalog", "disabled"] as const) {
    const fixture = reviewFixture();
    const view = await fixture.controller.refresh({});
    if (change === "current") fixture.state.current = { modelId: "externally-selected" };
    if (change === "catalog") fixture.state.catalog = { list: [...roster(), { id: "new-host-model" }] };
    if (change === "disabled") fixture.state.catalog = { list: [{ id: "current" }, { id: "fast", disabled: true }] };
    const result = await fixture.controller.decide({}, { adviceId: view.adviceId, choice: "accept" });
    assert.equal(result.decision, "unconfirmed");
    assert.equal(result.canAccept, false);
    assert.equal(fixture.switches.length, 0);
    await assert.rejects(fixture.controller.decide({}, { adviceId: view.adviceId, choice: "accept" }), /already decided|stale/);
    const refreshed = await fixture.controller.refresh({});
    assert.equal(refreshed.canAccept, false);
    assert.equal(refreshed.decision, "unconfirmed");
  }
});

test("controller retains uncurated and disabled models in a 10,000-entry roster but never recommends them", async () => {
  const fixture = reviewFixture();
  const list = [...roster(), ...Array.from({ length: 9_996 }, (_, i) => ({
    id: `uncurated/provider-${i}`, name: "Fast model", priceCategory: "fast", categories: ["fast"],
  }))];
  fixture.state.catalog = { list };
  const view = await fixture.controller.refresh({});
  assert.equal(view.availableModels.length, 10_000);
  assert.deepEqual(view.availableModels, parseSessionModelCatalog({ list }));
  assert.equal(view.result.recommendedModelId, "fast");
  assert.deepEqual(view.result.eligibleModelIds, ["fast"]);
  assert.equal(ModelReviewViewSchema.safeParse(view).success, true);
  fixture.state.catalog = { list: [{ id: "current" }, { id: "fast", disabled: true }, ...list.slice(2)] };
  const disabled = await fixture.controller.refresh({});
  assert.equal(disabled.availableModels.length, 10_000);
  assert.equal(disabled.result.action, "keep-current");
  assert.equal(disabled.result.recommendedModelId, null);
  assert.deepEqual(disabled.result.eligibleModelIds, []);
  assert.equal(disabled.canAccept, false);
  assert.equal(fixture.switches.length, 0);
});

test("controller missing host metadata never substitutes policy entries or price categories", async () => {
  for (const missing of ["current", "catalog", "both"] as const) {
    const fixture = reviewFixture();
    if (missing !== "catalog") fixture.state.current = { name: "Current display name" };
    if (missing !== "current") fixture.state.catalog = { priceCategories: ["current", "fast"] };
    const view = await fixture.controller.refresh({});
    assert.equal(view.result.status, "unavailable");
    assert.equal(view.result.recommendedModelId, null);
    assert.equal(view.canAccept, false);
    assert.equal(view.currentContextWindowTokens, null);
    assert.equal(view.observedCurrentModelId, missing === "catalog" ? "current" : null);
    assert.deepEqual(view.availableModels, missing === "current" ? parseSessionModelCatalog({ list: roster() }) : []);
    await assert.rejects(fixture.controller.decide({}, { adviceId: view.adviceId, choice: "accept" }), /no current eligible/i);
    assert.equal(fixture.switches.length, 0);
  }
});

test("controller strict decisions reject hostile fields and caller-selected model IDs without consuming advice", async () => {
  const fixture = reviewFixture();
  const view = await fixture.controller.refresh({});
  for (const selection of [
    { adviceId: view.adviceId, choice: "accept", modelId: "attacker" },
    { adviceId: view.adviceId, choice: "accept", modelId: "fast" },
    { adviceId: view.adviceId, choice: "accept", recommendedModelId: "attacker" },
    { adviceId: view.adviceId, choice: "accept", automaticRouting: true },
    { adviceId: view.adviceId, choice: "accept", prompt: "send this instead", policyVersion: "attacker" },
    { adviceId: view.adviceId, choice: "switch" }, { adviceId: "invalid", choice: "accept" }, null,
  ]) {
    await assert.rejects(fixture.controller.decide({}, selection));
    assert.equal(fixture.switches.length, 0);
  }
  view.result.recommendedModelId = "attacker";
  view.availableModels.length = 0;
  const accepted = await fixture.controller.decide({}, { adviceId: view.adviceId, choice: "accept" });
  assert.equal(accepted.decision, "accepted");
  assert.equal(accepted.result.recommendedModelId, "fast");
  assert.equal(fixture.switches[0]?.modelId, "fast", "Only internally bound advice controls the target.");
});

test("controller validates and snapshots the versioned policy, not caller mutations", async () => {
  const fixture = hostFixture();
  const input = request();
  const curated = policy();
  const controller = createModelReviewController({ host: fixture.host, policy: curated, async context() { return input; } });
  curated.version = "mutated-policy-v2";
  curated.entries[1]!.modelId = "external/provider:uncurated-v9";
  const view = await controller.refresh({});
  assert.equal(view.policyVersion, "synthetic-host-policy-v1");
  assert.equal(view.result.recommendedModelId, "fast");
  for (const version of ["", "two words", "v".repeat(129)]) {
    assert.throws(() => createModelReviewController({ host: fixture.host, policy: { ...policy(), version }, async context() { return input; } }));
  }
  assert.equal(fixture.switches.length, 0);
});

test("concurrent controller accepts serialize into exactly one confirmed host mutation", async () => {
  const fixture = reviewFixture();
  const view = await fixture.controller.refresh({});
  const entered = deferred<void>();
  const release = deferred<void>();
  fixture.hooks.switchTo = async (input) => {
    entered.resolve();
    await release.promise;
    fixture.state.current = { modelId: input.modelId };
    return fixture.state.current;
  };
  const decision = { adviceId: view.adviceId, choice: "accept" };
  const pending = Promise.allSettled([fixture.controller.decide({}, decision), fixture.controller.decide({}, decision)]);
  await entered.promise;
  assert.equal(fixture.switches.length, 1);
  release.resolve();
  const results = await pending;
  assert.equal(results[0]?.status, "fulfilled");
  if (results[0]?.status === "fulfilled") assert.equal(results[0].value.decision, "accepted");
  assert.equal(results[1]?.status, "rejected");
  if (results[1]?.status === "rejected") assert.match(String(results[1].reason), /stale|already decided/);
  assert.equal(fixture.switches.length, 1);
});

test("controller queued/confirmation/wrong-model outcomes stay unconfirmed across refresh and concurrent accepts", async () => {
  for (const response of [{ modelId: "fast", deferred: true }, { modelId: "fast", confirmation: {} }, { modelId: "wrong" }]) {
    const fixture = reviewFixture();
    fixture.hooks.switchTo = async () => response;
    const view = await fixture.controller.refresh({});
    const decision = { adviceId: view.adviceId, choice: "accept" };
    const results = await Promise.allSettled([fixture.controller.decide({}, decision), fixture.controller.decide({}, decision)]);
    assert.equal(results[0]?.status, "fulfilled");
    if (results[0]?.status === "fulfilled") {
      assert.equal(results[0].value.decision, "unconfirmed");
      assert.equal(results[0].value.canAccept, false);
    }
    assert.equal(results[1]?.status, "rejected");
    const refreshed = await fixture.controller.refresh({});
    assert.equal(refreshed.decision, "unconfirmed");
    assert.equal(refreshed.canAccept, false);
    await assert.rejects(fixture.controller.decide({}, { adviceId: refreshed.adviceId, choice: "accept" }));
    assert.equal(fixture.switches.length, 1);
  }
});

test("controller close aborts in-flight host metadata and forbids mutation or further reviews", async () => {
  const fixture = hostFixture();
  const entered = deferred<void>();
  const late = deferred<unknown>();
  fixture.hooks.list = async () => { entered.resolve(); return late.promise; };
  let observedSignal: AbortSignal | undefined;
  const host: CustomerModelPort = {
    async read(signal) { observedSignal = signal; return fixture.host.read(signal); },
    acceptSuggestion: fixture.host.acceptSuggestion,
  };
  const input = request();
  const controller = createModelReviewController({ host, policy: policy(), async context() { return input; } });
  const pending = assert.rejects(controller.refresh({}));
  await entered.promise;
  controller.close();
  assert.equal(observedSignal?.aborted, true);
  await pending;
  late.resolve({ list: roster() });
  await assert.rejects(controller.refresh({}), /closed/);
  await assert.rejects(controller.decide({}, { adviceId: randomUUID(), choice: "accept" }), /closed/);
  assert.equal(fixture.switches.length, 0);
});

test("controller close during acceptance metadata revalidation aborts before switchTo", async () => {
  const fixture = reviewFixture();
  const view = await fixture.controller.refresh({});
  const entered = deferred<void>();
  const late = deferred<unknown>();
  fixture.hooks.list = async () => { entered.resolve(); return late.promise; };
  const pending = fixture.controller.decide({}, { adviceId: view.adviceId, choice: "accept" });
  await entered.promise;
  fixture.controller.close();
  const outcome = await pending;
  assert.equal(outcome.decision, "unconfirmed");
  assert.equal(outcome.canAccept, false);
  late.resolve({ list: roster() });
  assert.equal(fixture.switches.length, 0);
  await assert.rejects(fixture.controller.decide({}, { adviceId: view.adviceId, choice: "accept" }), /closed/);
});