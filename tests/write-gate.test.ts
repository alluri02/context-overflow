import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyDurableToolCall,
  enforceWriteGate,
  isMissingReviewGate,
  readWriteGate,
} from "../apps/plugin/dist/write-gate.js";
import { pluginFixture } from "./plugin-helpers.ts";

test("write gate fails closed for unknown tools and shell commands while preserving audited reads", () => {
  for (const [toolName, args] of [
    ["apply_patch", {}],
    ["functions.edit", { path: "src/example.ts" }],
    ["create_pull_request", { title: "Example" }],
    ["github-mcp-server__create_issue", { title: "Example" }],
    ["powershell", { command: "Set-Content -Path .\\result.txt -Value done" }],
    ["bash", { command: "git add . && git commit -m test" }],
    ["powershell", { command: "Get-Content .\\input.txt > .\\copy.txt" }],
    ["powershell", { command: "curl.exe -X POST http://127.0.0.1:5000/api/decision" }],
    ["bash", { command: "curl --data-binary @evidence.txt http://127.0.0.1:5000/api/evidence" }],
    ["powershell", { command: "Invoke-RestMethod -Uri http://127.0.0.1:5000/api/decision -Method Post -Body $body" }],
    ["powershell", { command: "iwr http://127.0.0.1:5000/api/evidence" }],
    ["bash", { command: "python -c \"open('x','w').write('x')\"" }],
    ["powershell", { command: "node -e \"require('fs').writeFileSync('x','y')\"" }],
    ["bash", { command: "git apply fix.patch" }],
    ["bash", { command: "npm test -- --runInBand" }],
    ["functions.complete_workspace_file_draft_resolution", {}],
    ["invoke_canvas_action", { actionName: "click_element", input: { ref: "e1" } }],
    ["playwright_browser_click", { ref: "e1" }],
  ] as const) {
    assert.equal(classifyDurableToolCall(toolName, args).durable, true, toolName);
  }
  for (const [toolName, args] of [
    ["view", { path: "src/example.ts" }],
    ["rg", { pattern: "needle" }],
    ["powershell", { command: "Get-Content .\\input.txt" }],
    ["bash", { command: "git --no-pager status --short" }],
    ["powershell", { command: "node --version" }],
    ["skill", { skill: "prepare-context" }],
    ["open_canvas", { canvasId: "context-overflow-review" }],
    ["invoke_canvas_action", { actionName: "read_page", input: { page_id: "review" } }],
  ] as const) {
    assert.equal(classifyDurableToolCall(toolName, args).durable, false, toolName);
  }
});

test("write gate blocks unavailable and insufficient evidence, cautions on partial, and preserves normal permissions when sufficient", async (context) => {
  const fixture = await pluginFixture(context);
  const unavailable = await readWriteGate(fixture.configPath);
  assert.deepEqual(unavailable, { status: "unavailable", code: "missing-review" });
  assert.equal(isMissingReviewGate(unavailable), true);
  assert.equal(isMissingReviewGate({ status: "unavailable", code: "invalid-config" }), false);
  assert.equal(enforceWriteGate(unavailable).decision, "deny");
  const receipt = await fixture.prepare();
  const current = await readWriteGate(fixture.configPath);
  assert.equal(current.status, "ready");
  assert.equal(isMissingReviewGate(current), false);
  assert.equal(receipt.schemaVersion, 2);
  if (receipt.schemaVersion !== 2) throw new Error("Expected pipeline receipt v2.");
  const coverage = receipt.evidenceCoverage;
  assert.equal(current.status === "ready" && current.percent, coverage.coverage);
  assert.equal(enforceWriteGate(current).decision,
    coverage.verdict === "invalid" || coverage.verdict === "insufficient" ? "deny"
      : coverage.verdict === "partial" ? "caution" : "allow");
  assert.equal(enforceWriteGate({
    status: "ready",
    verdict: "partial",
    decision: "proceed",
    percent: 76,
    reviewStatus: "pending",
    readiness: "ready",
    integrity: "validated",
  }).decision, "caution");
  assert.deepEqual(enforceWriteGate({
    status: "ready",
    verdict: "sufficient",
    decision: "proceed",
    percent: 100,
    reviewStatus: "pending",
    readiness: "ready",
    integrity: "validated",
  }), { decision: "allow" });
});
