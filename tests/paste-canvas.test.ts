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
  };
}

test("automatic paste canvas protects mutations and drives evidence, continue, and cancel callbacks", async (context) => {
  const module = await import(new URL("../.github/extensions/context-overflow/paste-canvas.mjs", import.meta.url).href) as {
    startAutomaticPasteCanvas(options: {
      workflow: {
        current(): Promise<CanvasState>;
        addEvidence(content: string): Promise<CanvasState>;
        continueWithPreparedContext(): Promise<{ prompt: string; state: CanvasState }>;
        retryAfterSendFailure(): Promise<void>;
        cancel(): Promise<CanvasState>;
      };
      onContinue(prompt: string): Promise<void>;
      onCancel(): Promise<void>;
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
    },
  };
  let state = base;
  let continued = "";
  let cancelled = false;
  const opened = await module.startAutomaticPasteCanvas({
    workflow: {
      async current() { return state; },
      async addEvidence(content) {
        assert.equal(content, "dotnet test --filter Settlement");
        state = { ...base, summary: { ...base.summary, percent: 72 } };
        return state;
      },
      async continueWithPreparedContext() {
        state = { ...state, stage: "active" };
        return { prompt: "prepared prompt", state };
      },
      async retryAfterSendFailure() {
        state = { ...state, stage: "awaiting-decision" };
      },
      async cancel() {
        state = { ...state, stage: "cancelled" };
        return state;
      },
    },
    async onContinue(prompt) { continued = prompt; },
    async onCancel() { cancelled = true; },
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
  assert.match(await page.text(), /Continue with reduced context/);
  assert.equal((await fetch(`${location.origin}/api/state`)).status, 403);

  const initial = await fetch(`${location.origin}/api/state`, {
    headers: { "x-context-overflow-token": token },
  });
  assert.equal(initial.status, 200);
  assert.equal((await initial.json() as CanvasState).summary.savedPercent, 97);

  const evidence = await fetch(`${location.origin}/api/evidence`, {
    method: "POST",
    headers,
    body: JSON.stringify({ content: "dotnet test --filter Settlement" }),
  });
  assert.equal(evidence.status, 200);
  assert.equal((await evidence.json() as CanvasState).summary.percent, 72);

  const continuedResponse = await fetch(`${location.origin}/api/continue`, {
    method: "POST",
    headers,
    body: "{}",
  });
  assert.equal(continuedResponse.status, 200);
  assert.equal(continued, "prepared prompt");

  state = base;
  const cancelledResponse = await fetch(`${location.origin}/api/cancel`, {
    method: "POST",
    headers,
    body: "{}",
  });
  assert.equal(cancelledResponse.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 75));
  assert.equal(cancelled, true);
});
