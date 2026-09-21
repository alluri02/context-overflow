import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createAutomaticPasteWorkflow } from "../apps/plugin/dist/paste-workflow.js";
import { temporaryDirectory } from "./cli-helpers.ts";

test("pipeline canvas validates fractional v2 score metadata and retains legacy compatibility", async (context) => {
  const module = await import(new URL("../apps/plugin/copilot-extension/context-overflow/paste-canvas.mjs", import.meta.url).href) as {
    validateAutomaticPasteState(value: unknown): unknown;
  };
  const digest = `sha256:${"a".repeat(64)}`;
  const assessmentHandle = `blob:sha256:${"b".repeat(64)}`;
  const generation = "11111111-1111-4111-8111-111111111111";
  const reportDigest = `sha256:${"d".repeat(64)}`;
  const deliveryDigest = `sha256:${"e".repeat(64)}`;
  const binding = {
    schemaVersion: 2,
    anchorCaseHandle: assessmentHandle,
    caseHandle: `blob:sha256:${"c".repeat(64)}`,
    generation,
    revision: 3,
    packageDigest: digest,
    payloadDigest: digest,
    anchorPreparation: { revision: 1, digest },
    casePreparation: { revision: 1, digest },
    pipeline: {
      assessment: { handle: assessmentHandle, digest, schemaVersion: 1 },
      projection: { digest, schemaVersion: 1, kind: "automatic-conversation" as const },
      task: null,
      sources: [{ sourceId: "source", hash: digest }],
      classification: {
        label: "ci_failure" as const,
        routing: "ci-failure" as const,
        classifierVersion: "binary-workflow-rules-v2" as const,
      },
      policy: {
        classifierVersion: "binary-workflow-rules-v2",
        analysisVersion: "analysis-v1",
        reductionPolicyVersion: "v1",
      },
      evidenceCoverage: {
        handle: `blob:sha256:${"f".repeat(64)}`,
        digest: `sha256:${"1".repeat(64)}`,
        schemaVersion: 2,
        reportDigest,
        deliveryDigest,
      },
    },
  };
  const evaluations = [
    ["CQ-01", "noise", "not-detected"],
    ["CQ-02", "noise", "not-detected"],
    ["CQ-04", "noise", "detected"],
    ["CQ-05", "noise", "not-applicable"],
    ["CQ-03", "gap", "not-evaluated"],
    ["CQ-06", "gap", "not-evaluated"],
    ["CQ-07", "conflict", "not-evaluated"],
    ["legacy-conflict", "conflict", "not-evaluated"],
  ].map(([detectorId, category, outcome]) => ({ detectorId, category, outcome }));
  const pipeline = {
    assessment: { handle: assessmentHandle, digest, schemaVersion: 1 },
    projection: { digest, schemaVersion: 1, kind: "automatic-conversation" as const, policyVersion: "projection-v1" },
    classification: {
      label: "ci_failure" as const,
      routing: "ci-failure" as const,
      classifierVersion: "binary-workflow-rules-v2" as const,
      confidence: 0.9,
      ambiguous: false,
      reason: "The task and source evidence identify a CI failure.",
    },
    policy: {
      classifierVersion: "binary-workflow-rules-v2",
      analysisVersion: "analysis-v1",
      reductionPolicyVersion: "v1",
    },
    evidenceCoverage: {
      method: "evidence-coverage-v2" as const,
      schemaVersion: 2,
      status: "available" as const,
      workflow: "ci-failure" as const,
      coverage: 64.5,
      verdict: "partial" as const,
      action: "caution" as const,
      reportDigest,
    },
    gate: {
      method: "evidence-coverage-gate-v2" as const,
      workflow: "ci-failure" as const,
      requestedAction: "read" as const,
      decision: "proceed" as const,
      enforcement: "advisory" as const,
      exitCode: 0 as const,
      reportDigest,
      reasons: ["One parameter is incomplete."],
    },
    delivery: {
      digest: deliveryDigest,
      status: "sendable" as const,
      textHash: digest,
    },
    verification: {
      source: "verification-placeholder-v1" as const,
      implementation: "passthrough-v1" as const,
      status: "not-implemented" as const,
      decision: "not-evaluated" as const,
      verificationScore: null,
    },
    cq: {
      evaluations,
      findings: [
        { findingId: "gap-1", detectorId: "CQ-06", category: "gap", requirementId: "missing-source", factKind: null },
        { findingId: "legacy-1", detectorId: "legacy-conflict", category: "conflict", requirementId: null, factKind: "legacy-conflict" },
      ],
      findingCount: 2,
      compression: {
        schemaVersion: 1,
        bytes: { before: 100, after: 40 },
        outcome: "reduced" as const,
        operationCount: 1,
        protectedEvidenceCount: 1,
      },
    },
  };
  const state = {
    schemaVersion: 2,
    stage: "awaiting-decision" as const,
    anchor: binding.anchorCaseHandle,
    binding,
    request: "Diagnose the failure.",
    sourceCount: 1,
    lineCount: 40,
    summary: {
      lineCount: 40,
      sourceCount: 1,
      percent: 64.5,
      verdict: "partial" as const,
      decision: "gather-more-evidence" as const,
      readiness: "ready" as const,
      statement: "One evidence class remains incomplete.",
      originalTokens: 100,
      preparedTokens: 40,
      savedTokens: 60,
      savedPercent: 60,
      missing: ["The exact source is absent."],
      namedButAbsent: [],
      signals: Array.from({ length: 7 }, (_, index) => ({
        id: `CQ-0${index + 1}`,
        label: `Signal ${index + 1}`,
        status: "not-applicable",
        finding: "No signal.",
      })),
      selectedSignal: null,
      suggestedPrompt: "Diagnose the failure.\n\nEvidence:\nERROR synthetic",
      suggestions: ["Add the exact source."],
      tokenizer: "utf8-bytes-div-4 v1",
      tokenMethod: "estimate" as const,
      workflow: {
        label: "ci_failure" as const,
        confidence: 0.9,
        ambiguous: false,
        reason: "Compatibility workflow projection.",
      },
      pipeline,
    },
    decisionAt: null,
    pipeline: {
      assessmentDigest: digest,
      assessmentVersion: 1,
      projectionDigest: digest,
      projectionVersion: 1,
      projectionKind: "automatic-conversation" as const,
      taskHash: null,
      classification: "ci_failure" as const,
      routing: "ci-failure" as const,
      classifierVersion: "binary-workflow-rules-v2" as const,
      policyVersion: "v1",
      reviewGeneration: generation,
      reviewRevision: 3,
    },
  };

  assert.strictEqual(module.validateAutomaticPasteState(state), state);
  const legacyPipeline = {
    ...pipeline,
    evidenceCoverage: undefined,
    gate: undefined,
    delivery: undefined,
    legacySufficiency: {
      source: "legacy-sufficiency-v1" as const,
      method: "evidence-sufficiency-v1" as const,
      percent: 64,
      verdict: "partial" as const,
    },
  };
  const legacyState = {
    ...state,
    binding: {
      ...binding,
      pipeline: { ...binding.pipeline, evidenceCoverage: undefined },
    },
    summary: { ...state.summary, percent: 64, pipeline: legacyPipeline },
  };
  assert.strictEqual(module.validateAutomaticPasteState(legacyState), legacyState);
  const legacyAutomaticState = {
    ...state,
    schemaVersion: 1,
    binding: {
      anchorCaseHandle: binding.anchorCaseHandle,
      caseHandle: binding.caseHandle,
      generation: binding.generation,
      revision: binding.revision,
      packageDigest: binding.packageDigest,
      payloadDigest: binding.payloadDigest,
      anchorPreparation: binding.anchorPreparation,
      casePreparation: binding.casePreparation,
    },
    summary: {
      ...state.summary,
      percent: 64,
      verdict: "partial" as const,
      pipeline: undefined,
    },
    pipeline: undefined,
  };
  assert.strictEqual(
    module.validateAutomaticPasteState(legacyAutomaticState),
    legacyAutomaticState,
  );
  assert.throws(() => module.validateAutomaticPasteState({ ...state, schemaVersion: 3 }), /unsupported summary payload version/);
  assert.throws(() => module.validateAutomaticPasteState({
    ...state,
    summary: { ...state.summary, signals: undefined },
  }), /summary signals array is missing/);
  assert.throws(() => module.validateAutomaticPasteState({
    ...state,
    summary: {
      ...state.summary,
      pipeline: {
        ...state.summary.pipeline,
        classification: { ...state.summary.pipeline.classification, routing: "bug-fix" },
      },
    },
  }), /binary classifier metadata|review binding is incomplete/);
  assert.throws(() => module.validateAutomaticPasteState({
    ...state,
    pipeline: { ...state.pipeline, projectionDigest: `sha256:${"2".repeat(64)}` },
  }), /not bound to the binary classification envelope/);
  assert.equal(state.summary.signals.length, 7);
  assert.equal(state.summary.pipeline.cq.findings.at(-1)?.detectorId, "legacy-conflict");

  const opened = await (await import(new URL("../apps/plugin/copilot-extension/context-overflow/paste-canvas.mjs", import.meta.url).href) as {
    startAutomaticPasteCanvas(options: {
      workflow: { current(): Promise<typeof state> };
      onContinue(prompt: string): Promise<void>;
    }): Promise<{ url: string; close(): Promise<void> }>;
  }).startAutomaticPasteCanvas({
    workflow: { async current() { return state; } },
    async onContinue() {},
  });

  context.after(() => opened.close());
  const page = await fetch(new URL(opened.url).origin);
  const html = await page.text();
  assert.doesNotMatch(html, /Pipeline observations/);
  assert.doesNotMatch(html, /pipeline-verification/);
  assert.match(html, /Go ahead with original prompt/);
  assert.match(html, /Use edited prompt and rescore/);
  assert.match(html, /Go ahead with edited prompt/);
  assert.match(html, /validateAutomaticPasteState/);

  const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "the canvas response must embed a client script.");
  const stubElement = () => {
    const handlers = new Map<string, (event: { type: string }) => void>();
    const classes = new Set(["hidden"]);
    return {
      textContent: "",
      className: "",
      value: "",
      selectionStart: 0,
      selectionEnd: 0,
      disabled: false,
      handlers,
      setAttribute() {},
      focus() {},
      click() {},
      dispatchEvent(event: { type: string }) {
        handlers.get(event.type)?.(event);
        return true;
      },
      replaceChildren() {},
      append() {},
      addEventListener(type: string, handler: (event: { type: string }) => void) {
        handlers.set(type, handler);
      },
      classList: {
        toggle(name: string, force?: boolean) {
          if (force === undefined ? !classes.has(name) : force) classes.add(name);
          else classes.delete(name);
        },
        contains(name: string) { return classes.has(name); },
      },
    };
  };
  const elements = new Map<string, ReturnType<typeof stubElement>>();
  const sandbox: Record<string, unknown> = {
    document: {
      getElementById: (id: string) => {
        if (!elements.has(id)) elements.set(id, stubElement());
        return elements.get(id);
      },
      createElement: () => stubElement(),
      querySelectorAll: () => [],
    },
    fetch: async () => ({ ok: true, json: async () => state }),
    Intl, Event, TextEncoder, console: { log() {} }, URL,
  };
  vm.createContext(sandbox);
  vm.runInContext(script!, sandbox);
  assert.doesNotThrow(
    () => vm.runInContext(`render(${JSON.stringify(state)});`, sandbox),
    "the embedded client script must define every identifier render() depends on (e.g. canvasRecord); a name only reachable server-side throws ReferenceError in the real browser.",
  );
  const prompt = elements.get("suggested-prompt");
  const terminalCaptureElement = elements.get("terminal-capture") ?? (() => {
    const element = stubElement();
    elements.set("terminal-capture", element);
    return element;
  })();
  const terminalInputElement = elements.get("terminal-input") ?? (() => {
    const element = stubElement();
    elements.set("terminal-input", element);
    return element;
  })();
  assert.ok(prompt && terminalCaptureElement && terminalInputElement);
  prompt.value = "Diagnose @";
  prompt.selectionStart = prompt.value.length;
  prompt.selectionEnd = prompt.value.length;
  assert.ok(prompt.handlers.has("input"));
  prompt.handlers.get("input")?.({ type: "input" });
  elements.get("add-terminal")?.handlers.get("click")?.({ type: "click" });
  assert.equal(terminalCaptureElement.classList.contains("hidden"), false);
  terminalInputElement.value = "FAIL: terminal evidence";
  elements.get("insert-terminal")?.handlers.get("click")?.({ type: "click" });
  assert.match(prompt.value, /\[Terminal output\]\nFAIL: terminal evidence/);
  vm.runInContext(`render(${JSON.stringify({
    ...state,
    summary: {
      ...state.summary,
      suggestedPrompt: "Evidence\n\n<canvas-context>\n- closed terminal\n</canvas-context>",
    },
  })});`, sandbox);
  assert.equal(prompt.value, "Evidence");
});

test("canvas validator accepts a real production v2 state with a fractional score", async (context) => {
  const directory = await temporaryDirectory(context);
  const workflow = createAutomaticPasteWorkflow(join(directory, "fractional-canvas"));
  const content = [
    "Tests 5 failed",
    "Error: only parsed failure",
    ...Array.from({ length: 45 }, (_, index) => `INFO line ${index}`),
  ].join("\n");
  const result = await workflow.handlePrompt(`Diagnose all failures\n\n${content}`);
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected a production automatic review.");
  assert.equal(Number.isInteger(result.summary.percent), false);
  const state = await workflow.current();
  assert.ok(state?.schemaVersion === 2);
  const module = await import(
    new URL("../apps/plugin/copilot-extension/context-overflow/paste-canvas.mjs", import.meta.url).href
  ) as { validateAutomaticPasteState(value: unknown): unknown };
  assert.strictEqual(module.validateAutomaticPasteState(state), state);
});
