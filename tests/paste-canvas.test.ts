import assert from "node:assert/strict";
import test from "node:test";

interface CanvasState {
  stage: string;
  summary: {
    percent: number;
    verdict: string;
    decision: string;
    statement: string;
    originalTokens: number;
    preparedTokens: number;
    savedTokens: number;
    savedPercent: number;
    missing: string[];
    namedButAbsent: string[];
    signals: Array<{ id: string; label: string; status: string; finding: string }>;
    selectedSignal: { id: string; label: string; status: string; finding: string } | null;
    suggestedPrompt: string;
    suggestions: string[];
    tokenizer: string;
    tokenMethod: string;
    workflow: {
      label: "ci_failure" | "bug_fix";
      confidence: number;
      ambiguous: boolean;
      reason: string;
    };
  };
}

test("automatic paste canvas asks one decision and drives evidence and Go ahead callbacks", async (context) => {
  const module = await import(new URL("../apps/plugin/copilot-extension/context-overflow/paste-canvas.mjs", import.meta.url).href) as {
    startAutomaticPasteCanvas(options: {
      workflow: {
        current(): Promise<CanvasState>;
        addEvidence(content: string): Promise<CanvasState>;
        rescoreEditedPrompt(prompt: string): Promise<CanvasState>;
        continueWithPreparedContext(
          expected: unknown,
          onContinue?: (prompt: string) => Promise<void>,
        ): Promise<{ prompt: string; state: CanvasState }>;
        continueWithOriginalPrompt(
          expected: unknown,
          onContinue?: (prompt: string) => Promise<void>,
        ): Promise<{ prompt: string; state: CanvasState }>;
        recordPresented(expected: unknown): Promise<void>;
        retryAfterSendFailure(request?: { outcome: "not-sent" }): Promise<void>;
      };
      onContinue(prompt: string): Promise<void>;
    }): Promise<{ url: string; close(): Promise<void> }>;
  };
  const base: CanvasState = {
    stage: "awaiting-decision",
    summary: {
      percent: 64,
      verdict: "partial",
      decision: "gather-more-evidence",
      statement: "Evidence sufficiency: 64% — one class remains incomplete.",
      originalTokens: 12_000,
      preparedTokens: 400,
      savedTokens: 11_600,
      savedPercent: 97,
      missing: ["The reproduction command is absent."],
      namedButAbsent: ["RateTable.cs"],
      signals: [{ id: "CQ-06", label: "Specific missing facts", status: "present", finding: "One exact source is missing." }],
      selectedSignal: { id: "CQ-06", label: "Specific missing facts", status: "present", finding: "One exact source is missing." },
      suggestedPrompt: "Diagnose settlement.\n\nEvidence:\nFailure at RateTable.cs:87",
      suggestions: ["Add the exact RateTable.cs source captured by this run."],
      tokenizer: "utf8-bytes-div-4 v1",
      tokenMethod: "estimate",
      workflow: {
        label: "ci_failure",
        confidence: 0.73,
        ambiguous: false,
        reason: "CI provider and failed-run evidence are decisive.",
      },
    },
  };
  let state = base;
  let continued = "";
  let continueRequest: unknown;
  let originalRequest: unknown;
  let presentedRequest: unknown;
  const opened = await module.startAutomaticPasteCanvas({
    workflow: {
      async current() { return state; },
      async addEvidence(content) {
        assert.equal(content, "dotnet test --filter Settlement");
        state = { ...base, summary: { ...base.summary, percent: 72 } };
        return state;
      },
      async rescoreEditedPrompt(prompt) {
        assert.equal(prompt, "edited prompt");
        state = { ...state, summary: { ...state.summary, suggestedPrompt: prompt, percent: 81 } };
        return state;
      },
      async continueWithPreparedContext(expected, dispatch) {
        continueRequest = expected;
        state = { ...state, stage: "active" };
        if (dispatch !== undefined) await dispatch("prepared prompt");
        return { prompt: "prepared prompt", state };
      },
      async continueWithOriginalPrompt(expected, dispatch) {
        originalRequest = expected;
        state = { ...state, stage: "active" };
        if (dispatch !== undefined) await dispatch("original prompt");
        return { prompt: "original prompt", state };
      },
      async recordPresented(expected) {
        presentedRequest = expected;
      },
      async retryAfterSendFailure() {
        state = { ...state, stage: "awaiting-decision" };
      },
    },
    async onContinue(prompt) { continued = prompt; },
  });
  context.after(() => opened.close());
  const location = new URL(opened.url);
  const token = location.hash.slice(1);
  const headers = {
    "content-type": "application/json",
    "x-context-overflow-token": token,
    origin: location.origin,
  };

  const page = await fetch(location.origin);
  assert.equal(page.status, 200);
  const pageText = await page.text();
  assert.match(pageText, /What would you like to do\?/);
  assert.match(pageText, /Go ahead with original prompt/);
  assert.match(pageText, /Use edited prompt and rescore/);
  assert.match(pageText, /Go ahead with assessed prompt/);
  assert.match(pageText, /estimated tokens/);
  assert.match(pageText, /Selected context action/);
  assert.match(pageText, /Workflow classification/);
  assert.match(pageText, /id="workflow-label"/);
  assert.match(pageText, /workflow-label.*\.textContent/s);
  assert.match(pageText, /Suggested reduced prompt/);
  assert.match(pageText, /id="suggested-prompt"[^>]*spellcheck="false"/);
  assert.doesNotMatch(pageText, /id="suggested-prompt"[^>]*readonly/);
  assert.doesNotMatch(pageText, /Pipeline observations/);
  assert.doesNotMatch(pageText, /pipeline-verification/);
  assert.match(pageText, /displayedState\.binding/);
  assert.match(pageText, /projectionDigest/);
  assert.doesNotMatch(pageText, /signal-status/);
  assert.match(pageText, /Suggested next steps/);
  assert.match(pageText, /id="cancel-terminal"/);
  assert.match(pageText, /id="mention-menu"/);
  assert.match(pageText, /id="file-input"/);
  assert.match(pageText, /id="terminal-input"/);
  const editedIndex = pageText.indexOf('id="go-ahead"');
  const rescoreIndex = pageText.indexOf('id="rescore"');
  const originalIndex = pageText.indexOf('id="go-original"');
  assert.ok(editedIndex >= 0 && editedIndex < rescoreIndex && rescoreIndex < originalIndex);
  assert.match(pageText, /id="go-ahead" class="primary"/);
  assert.match(pageText, /id="rescore" class="primary"/);
  assert.match(pageText, /id="go-original" class="original-option"/);
  assert.match(pageText, /\.card > \.actions > button \{ flex: 1 1 100%; width: 100%; \}/);
  assert.equal((await fetch(`${location.origin}/api/state`)).status, 403);

  const initial = await fetch(`${location.origin}/api/state`, {
    headers: { "x-context-overflow-token": token },
  });
  assert.equal(initial.status, 200);
  const initialState = await initial.json() as CanvasState;
  assert.equal(initialState.summary.savedPercent, 97);
  assert.equal(initialState.summary.workflow.label, "ci_failure");
  const presented = await fetch(`${location.origin}/api/presented`, {
    method: "POST",
    headers,
    body: JSON.stringify({ binding: { generation: "canvas-test" }, projectionDigest: "digest" }),
  });
  assert.equal(presented.status, 200);
  assert.deepEqual(presentedRequest, { binding: { generation: "canvas-test" }, projectionDigest: "digest" });

  const evidence = await fetch(`${location.origin}/api/evidence`, {
    method: "POST",
    headers,
    body: JSON.stringify({ content: "dotnet test --filter Settlement" }),
  });
  assert.equal(evidence.status, 200);
  assert.equal((await evidence.json() as CanvasState).summary.percent, 72);

  const rescored = await fetch(`${location.origin}/api/rescore`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "edited prompt" }),
  });
  assert.equal(rescored.status, 200);
  assert.equal((await rescored.json() as CanvasState).summary.percent, 81);

  const continuedResponse = await fetch(`${location.origin}/api/continue`, {
    method: "POST",
    headers,
    body: JSON.stringify({ binding: { generation: "canvas-test" }, projectionDigest: "digest" }),
  });
  assert.equal(continuedResponse.status, 200);
  assert.equal(continued, "prepared prompt");
  assert.deepEqual(continueRequest, { binding: { generation: "canvas-test" }, projectionDigest: "digest" });

  const original = await fetch(`${location.origin}/api/original`, {
    method: "POST",
    headers,
    body: JSON.stringify({ binding: { generation: "canvas-test" }, projectionDigest: "digest" }),
  });
  assert.equal(original.status, 200);
  assert.equal(continued, "original prompt");
  assert.deepEqual(originalRequest, { binding: { generation: "canvas-test" }, projectionDigest: "digest" });
});
