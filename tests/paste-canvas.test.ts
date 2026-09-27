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

interface CanvasAttachment {
  type: "file";
  path: string;
  displayName: string;
}

interface CanvasChip {
  locator: string;
  path: string;
  lines: number;
  mode: "attach" | "reduce";
}

test("automatic paste canvas asks one decision and drives evidence and Go ahead callbacks", async (context) => {
  const module = await import(new URL("../apps/plugin/copilot-extension/context-overflow/paste-canvas.mjs", import.meta.url).href) as {
    startAutomaticPasteCanvas(options: {
      workflow: {
        current(): Promise<CanvasState>;
        addEvidence(content: string): Promise<CanvasState>;
        rescoreEditedPrompt(prompt: string, attachments?: string[]): Promise<CanvasState>;
        listWorkspaceFiles(query: string): Promise<{ files: Array<{ path: string; attachable: boolean }>; truncated: boolean }>;
        describeAttachments(paths: string[]): Promise<CanvasChip[]>;
        storeUpload(name: string, content: string): Promise<CanvasChip>;
        continueWithPreparedContext(
          expected: unknown,
          onContinue?: (prompt: string, attachments?: CanvasAttachment[]) => Promise<void>,
        ): Promise<{ prompt: string; state: CanvasState }>;
        continueWithOriginalPrompt(
          expected: unknown,
          onContinue?: (prompt: string, attachments?: CanvasAttachment[]) => Promise<void>,
        ): Promise<{ prompt: string; state: CanvasState }>;
        recordPresented(expected: unknown): Promise<void>;
        retryAfterSendFailure(request?: { outcome: "not-sent" }): Promise<void>;
      };
      onContinue(prompt: string, attachments?: CanvasAttachment[]): Promise<void>;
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
  let continuedAttachments: CanvasAttachment[] | undefined;
  let continueRequest: unknown;
  let originalRequest: unknown;
  let presentedRequest: unknown;
  let listedQuery: string | undefined;
  let selectedPaths: string[] | undefined;
  let uploaded: { name: string; content: string } | undefined;
  const attachment: CanvasAttachment = { type: "file", path: "C:\\work\\src\\RateTable.cs", displayName: "src/RateTable.cs" };
  const opened = await module.startAutomaticPasteCanvas({
    workflow: {
      async current() { return state; },
      async addEvidence(content) {
        assert.equal(content, "dotnet test --filter Settlement");
        state = { ...base, summary: { ...base.summary, percent: 72 } };
        return state;
      },
      async rescoreEditedPrompt(prompt, attachments) {
        assert.equal(prompt, "edited prompt");
        assert.deepEqual(attachments, ["src/RateTable.cs"]);
        state = { ...state, summary: { ...state.summary, suggestedPrompt: prompt, percent: 81 } };
        return state;
      },
      async listWorkspaceFiles(query) {
        listedQuery = query;
        return {
          files: [{ path: "src/RateTable.cs", attachable: true }, { path: "logs/settlement.log", attachable: false }],
          truncated: false,
        };
      },
      async describeAttachments(paths) {
        selectedPaths = paths;
        return [
          { locator: "src/RateTable.cs", path: "src/RateTable.cs", lines: 120, mode: "attach" },
          { locator: "logs/settlement.log", path: "logs/settlement.log", lines: 900, mode: "reduce" },
        ];
      },
      async storeUpload(name, content) {
        uploaded = { name, content };
        return { locator: "upload:00000000-0000-4000-8000-000000000000-notes.log", path: "notes.log", lines: 1, mode: "reduce" };
      },
      async continueWithPreparedContext(expected, dispatch) {
        continueRequest = expected;
        state = { ...state, stage: "active" };
        if (dispatch !== undefined) await dispatch("prepared prompt", [attachment]);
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
    async onContinue(prompt, attachments) {
      continued = prompt;
      continuedAttachments = attachments;
    },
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
  assert.match(pageText, /Go ahead with edited prompt/);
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
  assert.match(pageText, /id="file-input"[^>]*\bmultiple\b/);
  assert.match(pageText, /Attach files/);
  assert.match(pageText, /Upload from this computer/);
  assert.doesNotMatch(pageText, /Upload file contents|Add workspace files/);
  assert.match(pageText, /id="file-picker"/);
  assert.match(pageText, /id="attachment-list"/);
  assert.match(pageText, /id="terminal-input"/);
  assert.match(pageText, /Terminal output inserted\. Rescore to update the evidence score\./);
  assert.match(pageText, /Attachment removed\. Rescore to update the evidence score\./);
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

  assert.equal((await fetch(`${location.origin}/api/files?q=rate`)).status, 403);
  const listed = await fetch(`${location.origin}/api/files?q=${encodeURIComponent("rate table")}`, {
    headers: { "x-context-overflow-token": token },
  });
  assert.equal(listed.status, 200);
  assert.equal(listedQuery, "rate table");
  assert.deepEqual((await listed.json() as { files: Array<{ path: string }> }).files.map(({ path }) => path), [
    "src/RateTable.cs",
    "logs/settlement.log",
  ]);
  const picked = await fetch(`${location.origin}/api/files`, {
    method: "POST",
    headers,
    body: JSON.stringify({ paths: ["src/RateTable.cs", "logs/settlement.log"] }),
  });
  assert.equal(picked.status, 200);
  assert.deepEqual(selectedPaths, ["src/RateTable.cs", "logs/settlement.log"]);
  assert.deepEqual((await picked.json() as CanvasChip[]).map(({ path, mode }) => ({ path, mode })), [
    { path: "src/RateTable.cs", mode: "attach" },
    { path: "logs/settlement.log", mode: "reduce" },
  ]);
  const upload = await fetch(`${location.origin}/api/uploads`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "notes.log", content: "FAIL Settlement" }),
  });
  assert.equal(upload.status, 200);
  assert.deepEqual(uploaded, { name: "notes.log", content: "FAIL Settlement" });
  assert.equal((await upload.json() as CanvasChip).path, "notes.log");
  const nothingPicked = await fetch(`${location.origin}/api/files`, {
    method: "POST",
    headers,
    body: JSON.stringify({ paths: [] }),
  });
  assert.equal(nothingPicked.status, 422);

  const rescored = await fetch(`${location.origin}/api/rescore`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: "edited prompt", attachments: ["src/RateTable.cs"] }),
  });
  assert.equal(rescored.status, 200);
  assert.equal((await rescored.json() as CanvasState).summary.percent, 81);

  const continuedResponse = await fetch(`${location.origin}/api/continue`, {
    method: "POST",
    headers,
    body: JSON.stringify({ binding: { generation: "canvas-test" }, projectionDigest: "digest", attachments: ["src/RateTable.cs"] }),
  });
  assert.equal(continuedResponse.status, 200);
  assert.equal(continued, "prepared prompt");
  assert.deepEqual(continuedAttachments, [attachment]);
  assert.deepEqual(continueRequest, {
    binding: { generation: "canvas-test" },
    projectionDigest: "digest",
    attachments: ["src/RateTable.cs"],
  });

  const original = await fetch(`${location.origin}/api/original`, {
    method: "POST",
    headers,
    body: JSON.stringify({ binding: { generation: "canvas-test" }, projectionDigest: "digest" }),
  });
  assert.equal(original.status, 200);
  assert.equal(continued, "original prompt");
  assert.deepEqual(originalRequest, { binding: { generation: "canvas-test" }, projectionDigest: "digest" });
});
