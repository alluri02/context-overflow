import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

const MAX_REQUEST_BYTES = 1024 * 1024 + 4096;
const CANVAS_HASH = /^sha256:[0-9a-f]{64}$/;
const CANVAS_HANDLE = /^blob:sha256:[0-9a-f]{64}$/;
const CANVAS_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CANONICAL_PIPELINE_DETECTORS = [
    "CQ-01", "CQ-02", "CQ-04", "CQ-05", "CQ-03", "CQ-06", "CQ-07", "legacy-conflict",
];

function canvasRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canvasText(value) {
    return typeof value === "string" && value.length > 0;
}

function canvasHash(value) {
    return typeof value === "string" && CANVAS_HASH.test(value);
}

function canvasHandle(value) {
    return typeof value === "string" && CANVAS_HANDLE.test(value);
}

function canvasBinding(value) {
    if (!canvasRecord(value) || !canvasHandle(value.anchorCaseHandle) || !canvasHandle(value.caseHandle)
        || !CANVAS_UUID.test(value.generation) || !Number.isSafeInteger(value.revision) || value.revision < 1
        || !canvasHash(value.packageDigest) || !canvasHash(value.payloadDigest)
        || !canvasRecord(value.anchorPreparation) || !canvasRecord(value.casePreparation)
        || !canvasRecord(value.pipeline) || value.schemaVersion !== 2) return false;
    const epoch = (item) => Number.isSafeInteger(item.revision) && item.revision >= 0
        && (item.revision === 0 ? item.digest === null : canvasHash(item.digest));
    const pipeline = value.pipeline;
    const classification = pipeline.classification;
    return epoch(value.anchorPreparation) && epoch(value.casePreparation)
        && canvasRecord(pipeline.assessment) && canvasHandle(pipeline.assessment.handle)
        && canvasHash(pipeline.assessment.digest) && pipeline.assessment.schemaVersion === 1
        && canvasRecord(pipeline.projection) && canvasHash(pipeline.projection.digest)
        && pipeline.projection.schemaVersion === 1
        && ["automatic-conversation", "configured-handoff", "manual"].includes(pipeline.projection.kind)
        && (pipeline.task === null || canvasHash(pipeline.task))
        && Array.isArray(pipeline.sources)
        && pipeline.sources.every((source) => canvasRecord(source)
            && canvasText(source.sourceId) && canvasHash(source.hash))
        && canvasRecord(classification)
        && (classification.label === "ci_failure" || classification.label === "bug_fix")
        && classification.routing === (classification.label === "ci_failure" ? "ci-failure" : "bug-fix")
        && classification.classifierVersion === "binary-workflow-rules-v1"
        && canvasRecord(pipeline.policy)
        && canvasText(pipeline.policy.classifierVersion)
        && canvasText(pipeline.policy.analysisVersion)
        && canvasText(pipeline.policy.reductionPolicyVersion);
}

function canvasPipelineSummary(summary) {
    if (!canvasRecord(summary) || !canvasRecord(summary.assessment)
        || !canvasRecord(summary.projection) || !canvasRecord(summary.classification)
        || !canvasRecord(summary.policy) || !canvasRecord(summary.legacySufficiency)
        || !canvasRecord(summary.verification) || !canvasRecord(summary.cq)) return false;
    const assessment = summary.assessment;
    const projection = summary.projection;
    const classification = summary.classification;
    const verification = summary.verification;
    const cq = summary.cq;
    const evaluations = cq.evaluations;
    const compression = cq.compression;
    return canvasHandle(assessment.handle) && canvasHash(assessment.digest) && assessment.schemaVersion === 1
        && canvasHash(projection.digest) && projection.schemaVersion === 1
        && ["automatic-conversation", "configured-handoff", "manual"].includes(projection.kind)
        && canvasText(projection.policyVersion)
        && (classification.label === "ci_failure" || classification.label === "bug_fix")
        && classification.routing === (classification.label === "ci_failure" ? "ci-failure" : "bug-fix")
        && classification.classifierVersion === "binary-workflow-rules-v1"
        && Number.isFinite(classification.confidence) && classification.confidence >= 0 && classification.confidence <= 1
        && typeof classification.ambiguous === "boolean" && canvasText(classification.reason)
        && summary.legacySufficiency.source === "legacy-sufficiency-v1"
        && Number.isSafeInteger(summary.legacySufficiency.percent)
        && ["insufficient", "partial", "sufficient"].includes(summary.legacySufficiency.verdict)
        && verification.source === "verification-placeholder-v1"
        && verification.implementation === "passthrough-v1"
        && verification.status === "not-implemented"
        && verification.decision === "not-evaluated"
        && verification.verificationScore === null
        && Array.isArray(evaluations) && evaluations.length === CANONICAL_PIPELINE_DETECTORS.length
        && evaluations.every((evaluation, index) => canvasRecord(evaluation)
            && evaluation.detectorId === CANONICAL_PIPELINE_DETECTORS[index]
            && canvasText(evaluation.category) && canvasText(evaluation.outcome))
        && Array.isArray(cq.findings)
        && Number.isSafeInteger(cq.findingCount) && cq.findingCount === cq.findings.length
        && canvasRecord(compression) && compression.schemaVersion === 1
        && canvasRecord(compression.bytes) && Number.isSafeInteger(compression.bytes.before)
        && Number.isSafeInteger(compression.bytes.after)
        && ["reduced", "unchanged", "expanded"].includes(compression.outcome)
        && Number.isSafeInteger(compression.operationCount) && Number.isSafeInteger(compression.protectedEvidenceCount)
        && cq.findings.every((finding) => canvasRecord(finding)
            && canvasText(finding.findingId) && canvasText(finding.detectorId)
            && (finding.category === "gap" || finding.category === "conflict"));
}

export function validateAutomaticPasteState(value) {
    const fail = (message) => {
        throw new Error(`Cannot display this automatic paste review: ${message} Refresh the review before continuing.`);
    };
    if (!canvasRecord(value)) fail("the review response is not a JSON object.");
    if (value.stage === "missing" && value.schemaVersion === undefined && value.summary === null) return value;
    if (![1, 2].includes(value.schemaVersion)) {
        fail(`unsupported summary payload version ${String(value.schemaVersion)}; expected version 1 or 2.`);
    }
    if (!canvasRecord(value.summary)) fail("the summary object is missing.");
    if (!Array.isArray(value.summary.signals)) fail("the summary signals array is missing.");
    if (!["awaiting-decision", "active", "completed", "cancelled"].includes(value.stage)
        || !canvasText(value.summary.statement)
        || !Number.isSafeInteger(value.summary.percent) || value.summary.percent < 0 || value.summary.percent > 100
        || !["insufficient", "partial", "sufficient"].includes(value.summary.verdict)
        || !["proceed", "gather-more-evidence"].includes(value.summary.decision)
        || !["unvalidated", "ready", "needs-evidence", "blocked"].includes(value.summary.readiness)
        || !Number.isSafeInteger(value.summary.originalTokens) || value.summary.originalTokens < 0
        || !Number.isSafeInteger(value.summary.preparedTokens) || value.summary.preparedTokens < 0
        || !Number.isSafeInteger(value.summary.savedTokens) || value.summary.savedTokens < 0
        || !Number.isSafeInteger(value.summary.savedPercent) || value.summary.savedPercent < 0 || value.summary.savedPercent > 100
        || !Array.isArray(value.summary.missing) || !value.summary.missing.every(canvasText)
        || !Array.isArray(value.summary.namedButAbsent) || !value.summary.namedButAbsent.every(canvasText)
        || value.summary.signals.length > 7
        || !value.summary.signals.every((signal) => canvasRecord(signal) && canvasText(signal.id)
            && canvasText(signal.label) && canvasText(signal.status) && canvasText(signal.finding))
        || (value.summary.selectedSignal !== null
          && (!canvasRecord(value.summary.selectedSignal) || !canvasText(value.summary.selectedSignal.id)
            || !canvasText(value.summary.selectedSignal.label) || !canvasText(value.summary.selectedSignal.status)
            || !canvasText(value.summary.selectedSignal.finding)))
        || !canvasText(value.summary.suggestedPrompt)
        || !Array.isArray(value.summary.suggestions) || !value.summary.suggestions.every(canvasText)
        || !canvasText(value.summary.tokenizer)
        || !["exact", "estimate"].includes(value.summary.tokenMethod)) {
        fail("the summary is missing a required field.");
    }
    if (value.schemaVersion === 1) {
        if (value.pipeline !== undefined || value.summary.pipeline !== undefined) {
            fail("pipeline metadata is not supported by the legacy summary version.");
        }
        return value;
    }
    if (!canvasBinding(value.binding) || !canvasRecord(value.pipeline)
        || !canvasPipelineSummary(value.summary.pipeline)) {
        fail("the version-2 pipeline summary, binary classifier metadata, or review binding is incomplete.");
    }
    const statePipeline = value.pipeline;
    const summaryPipeline = value.summary.pipeline;
    const bindingPipeline = value.binding.pipeline;
    if (statePipeline.assessmentVersion !== 1 || statePipeline.projectionVersion !== 1
        || !canvasHash(statePipeline.assessmentDigest) || !canvasHash(statePipeline.projectionDigest)
        || !["automatic-conversation", "configured-handoff", "manual"].includes(statePipeline.projectionKind)
        || (statePipeline.taskHash !== null && !canvasHash(statePipeline.taskHash))
        || (statePipeline.classification !== "ci_failure" && statePipeline.classification !== "bug_fix")
        || statePipeline.routing !== (statePipeline.classification === "ci_failure" ? "ci-failure" : "bug-fix")
        || statePipeline.classifierVersion !== "binary-workflow-rules-v1"
        || !canvasText(statePipeline.policyVersion)
        || statePipeline.reviewGeneration !== value.binding.generation
        || statePipeline.reviewRevision !== value.binding.revision
        || summaryPipeline.assessment.digest !== statePipeline.assessmentDigest
        || summaryPipeline.projection.digest !== statePipeline.projectionDigest
        || summaryPipeline.projection.kind !== statePipeline.projectionKind
        || summaryPipeline.legacySufficiency.percent !== value.summary.percent
        || summaryPipeline.legacySufficiency.verdict !== value.summary.verdict
        || summaryPipeline.classification.label !== statePipeline.classification
        || summaryPipeline.classification.routing !== statePipeline.routing
        || summaryPipeline.classification.classifierVersion !== statePipeline.classifierVersion
        || bindingPipeline.assessment.digest !== statePipeline.assessmentDigest
        || bindingPipeline.projection.digest !== statePipeline.projectionDigest
        || bindingPipeline.task !== statePipeline.taskHash
        || bindingPipeline.classification.label !== statePipeline.classification
        || bindingPipeline.classification.routing !== statePipeline.routing
        || bindingPipeline.classification.classifierVersion !== statePipeline.classifierVersion
        || bindingPipeline.policy.reductionPolicyVersion !== statePipeline.policyVersion) {
        fail("the displayed projection is not bound to the binary classification envelope and current review identity.");
    }
    return value;
}

function securityHeaders(response, nonce) {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Security-Policy",
        `default-src 'none'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'`);
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
}

function sendJson(response, status, value, nonce) {
    securityHeaders(response, nonce);
    response.statusCode = status;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(JSON.stringify(value));
}

async function readJson(request) {
    const chunks = [];
    let total = 0;
    for await (const chunk of request) {
        if (!Buffer.isBuffer(chunk)) throw new Error("Expected UTF-8 request bytes.");
        total += chunk.byteLength;
        if (total > MAX_REQUEST_BYTES) throw new Error("The pasted evidence exceeds the 1 MiB limit.");
        chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    const value = JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("Expected one JSON object.");
    }
    return value;
}

function isKnownNotSent(error) {
    return typeof error === "object"
        && error !== null
        && error.automaticPasteSendOutcome === "not-sent";
}

function html(token, nonce) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Context Overflow paste review</title>
<style>
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--background-color-default, #0d1117);
  color: var(--text-color-default, #f0f6fc);
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  font-size: var(--text-body-medium, 14px);
  line-height: var(--leading-body-medium, 20px);
}
main { max-width: 840px; margin: 0 auto; padding: 24px; }
h1 { margin: 0 0 6px; font-size: var(--text-title-large, 26px); line-height: var(--leading-title-large, 32px); }
h2 { margin: 22px 0 8px; font-size: 16px; }
p { margin: 8px 0; }
.muted { color: var(--text-color-muted, #8b949e); }
.card {
  margin-top: 18px;
  padding: 18px;
  border: 1px solid var(--border-color-default, #30363d);
  border-radius: 10px;
  background: var(--background-color-muted, #161b22);
}
.score-row { display: flex; align-items: end; justify-content: space-between; gap: 16px; }
.score { font-size: 42px; line-height: 1; font-weight: var(--font-weight-semibold, 600); }
.badge {
  display: inline-flex;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-color-default, #30363d);
  font-weight: var(--font-weight-semibold, 600);
}
.sufficient { color: var(--true-color-green, #3fb950); }
.partial { color: var(--true-color-yellow, #d29922); }
.insufficient { color: var(--true-color-red, #f85149); }
.present { color: var(--true-color-green, #3fb950); }
.absent { color: var(--true-color-red, #f85149); }
.not-applicable { color: var(--text-color-muted, #8b949e); }
.metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-top: 16px; }
.metric { padding: 12px; border: 1px solid var(--border-color-default, #30363d); border-radius: 8px; }
.metric strong { display: block; margin-top: 4px; font-size: 20px; }
.token-flow {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--border-color-default, #30363d);
  border-radius: 8px;
}
.token-number { font-size: 24px; font-weight: var(--font-weight-semibold, 600); }
.token-arrow { color: var(--text-color-muted, #8b949e); font-weight: var(--font-weight-semibold, 600); }
ul { padding-left: 20px; }
.signal-list { display: grid; gap: 8px; margin: 10px 0 0; padding: 0; list-style: none; }
.signal-row { display: grid; grid-template-columns: minmax(170px, .7fr) minmax(0, 1.3fr); gap: 8px 16px; padding: 10px 0; border-top: 1px solid var(--border-color-muted, #21262d); }
.signal-row:first-child { border-top: 0; }
.signal-name { font-weight: var(--font-weight-semibold, 600); }
.signal-finding { color: var(--text-color-muted, #8b949e); }
.suggestions { margin-bottom: 18px; }
button {
  appearance: none;
  border: 1px solid var(--border-color-default, #30363d);
  border-radius: 7px;
  padding: 8px 12px;
  background: var(--button-default-bgColor-rest, #21262d);
  color: var(--text-color-default, #f0f6fc);
  font: inherit;
  font-weight: var(--font-weight-semibold, 600);
  cursor: pointer;
}
button.primary { background: var(--button-primary-bgColor-rest, #238636); color: var(--color-white, #fff); }
button:disabled { cursor: not-allowed; opacity: .55; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 18px; }
.evidence { margin-top: 14px; }
textarea {
  width: 100%;
  min-height: 180px;
  resize: vertical;
  padding: 10px;
  border: 1px solid var(--border-color-default, #30363d);
  border-radius: 7px;
  background: var(--background-color-default, #0d1117);
  color: var(--text-color-default, #f0f6fc);
  font-family: var(--font-mono, Consolas, monospace);
}
.prompt-preview { min-height: 220px; max-height: 360px; overflow: auto; resize: vertical; }
.hidden { display: none; }
.notice { margin-top: 12px; min-height: 20px; }
@media (max-width: 620px) { .metrics { grid-template-columns: 1fr; } .signal-row { grid-template-columns: 1fr; gap: 3px; } }
</style>
</head>
<body>
<main>
  <h1>Context Overflow</h1>
  <p class="muted">The large paste was intercepted before it entered model context.</p>
  <section class="card" aria-live="polite">
    <div class="score-row">
      <div><div class="muted">Evidence sufficiency</div><div id="score" class="score">--%</div><small id="score-source" class="muted"></small></div>
      <span id="verdict" class="badge">Loading</span>
    </div>
    <p id="statement"></p>
    <h2>Workflow classification</h2>
    <div><span id="workflow-label" class="badge">Loading</span></div>
    <p id="workflow-reason" class="muted"></p>
    <p id="pipeline-verification" class="muted"></p>
    <h2>Estimated context</h2>
    <div class="token-flow">
      <span id="original" class="token-number">--</span>
      <span class="token-arrow">-&gt;</span>
      <span id="prepared" class="token-number">--</span>
      <span class="muted">estimated tokens</span>
    </div>
    <div class="metric"><span class="muted">Reduced</span><strong id="saved">--</strong></div>
    <p id="estimator" class="muted"></p>
    <h2>Selected context action</h2>
    <ul id="signals" class="signal-list"></ul>
    <h2>Pipeline observations</h2>
    <ul id="pipeline-observations" class="signal-list"></ul>
    <h2>Suggested reduced prompt</h2>
    <textarea id="suggested-prompt" class="prompt-preview" readonly aria-label="Suggested reduced prompt"></textarea>
    <h2>Missing or incomplete evidence</h2>
    <ul id="gaps"></ul>
    <h2>Suggested next steps</h2>
    <ol id="suggestions" class="suggestions"></ol>
    <h2>What would you like to do?</h2>
    <p class="muted">Choose one option. You can rescore after adding evidence.</p>
    <div class="actions">
      <button id="update" type="button">Update evidence</button>
      <button id="go-ahead" type="button">Go ahead with this evidence</button>
    </div>
    <form id="evidence-form" class="evidence hidden">
      <label for="evidence"><strong>Additional evidence</strong></label>
      <p class="muted">Paste the missing trace, test output, source excerpt, or reproduction command. It is processed locally before the agent sees it.</p>
      <textarea id="evidence" required maxlength="1048576"></textarea>
      <div class="actions">
        <button class="primary" type="submit">Add and rescore</button>
        <button id="hide-evidence" type="button">Close</button>
      </div>
    </form>
    <p id="notice" class="notice muted"></p>
  </section>
</main>
<script nonce="${nonce}">
const CANVAS_HASH = ${CANVAS_HASH.toString()};
const CANVAS_HANDLE = ${CANVAS_HANDLE.toString()};
const CANVAS_UUID = ${CANVAS_UUID.toString()};
const CANONICAL_PIPELINE_DETECTORS = ${JSON.stringify(CANONICAL_PIPELINE_DETECTORS)};
const canvasRecord = ${canvasRecord.toString()};
const canvasText = ${canvasText.toString()};
const canvasHash = ${canvasHash.toString()};
const canvasHandle = ${canvasHandle.toString()};
const canvasBinding = ${canvasBinding.toString()};
const canvasPipelineSummary = ${canvasPipelineSummary.toString()};
const validateAutomaticPasteState = ${validateAutomaticPasteState.toString()};
const token = ${JSON.stringify(token)};
const byId = (id) => document.getElementById(id);
const format = (value) => new Intl.NumberFormat().format(value);
let displayedState = null;
function renderPipelineObservations(pipeline) {
  const observations = byId("pipeline-observations");
  observations.replaceChildren();
  if (!pipeline) {
    const row = document.createElement("li");
    row.className = "signal-finding";
    row.textContent = "No pipeline observations are available for this legacy review.";
    observations.append(row);
    return;
  }
  for (const evaluation of pipeline.cq.evaluations) {
    const row = document.createElement("li");
    row.className = "signal-row";
    const heading = document.createElement("div");
    heading.className = "signal-name";
    heading.textContent = (evaluation.detectorId === "legacy-conflict" ? "Additional conflict · " : "Canonical CQ · ")
      + evaluation.detectorId;
    const finding = document.createElement("div");
    finding.className = "signal-finding";
    finding.textContent = evaluation.category + " · " + evaluation.outcome;
    row.append(heading, finding);
    observations.append(row);
  }
  for (const finding of pipeline.cq.findings) {
    const row = document.createElement("li");
    row.className = "signal-row";
    const heading = document.createElement("div");
    heading.className = "signal-name";
    heading.textContent = (finding.detectorId === "legacy-conflict" ? "Additional conflict · " : "")
      + finding.category + " · " + finding.detectorId + " · " + finding.findingId;
    const detail = document.createElement("div");
    detail.className = "signal-finding";
    const parts = [];
    if (finding.requirementId !== null && finding.requirementId !== undefined) parts.push("Requirement: " + finding.requirementId);
    if (finding.factKind !== null && finding.factKind !== undefined) parts.push("Fact: " + finding.factKind);
    if (finding.evidenceCoverage !== null && finding.evidenceCoverage !== undefined) parts.push("Coverage: " + finding.evidenceCoverage);
    if (finding.suggestedNextEvidence?.length) parts.push("Next: " + finding.suggestedNextEvidence.join("; "));
    detail.textContent = parts.length ? parts.join(" · ") : "Deterministic observation recorded.";
    row.append(heading, detail);
    observations.append(row);
  }
  if (pipeline.cq.evaluations.length === 0 && pipeline.cq.findings.length === 0) {
    const row = document.createElement("li");
    row.className = "signal-finding";
    row.textContent = "No pipeline observations were recorded.";
    observations.append(row);
  }
}
async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", "x-context-overflow-token": token, ...(options.headers || {}) },
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Request failed.");
  return payload;
}
function render(state) {
  const validated = validateAutomaticPasteState(state);
  displayedState = validated;
  state = validated;
  const summary = state.summary;
  byId("score").textContent = summary ? summary.percent + "%" : "--%";
  byId("score").className = "score " + (summary?.verdict || "");
  byId("score-source").textContent = summary?.pipeline
    ? "Legacy score · legacy-sufficiency-v1"
    : "";
  byId("verdict").textContent = summary ? summary.verdict + " · " + summary.decision : state.stage;
  byId("verdict").className = "badge " + (summary?.verdict || "");
  byId("statement").textContent = summary?.statement || "No active automatic paste review.";
  const pipelineClassification = summary?.pipeline?.classification;
  const workflow = pipelineClassification || summary?.workflow;
  byId("workflow-label").textContent = workflow
    ? (pipelineClassification
      ? pipelineClassification.label + " · " + pipelineClassification.routing + " · "
        + Math.round(pipelineClassification.confidence * 100) + "%"
        + (pipelineClassification.ambiguous ? " · ambiguous" : "")
        + " · " + pipelineClassification.classifierVersion
      : workflow.label + " · " + Math.round(workflow.confidence * 100) + "%"
        + (workflow.ambiguous ? " · ambiguous" : ""))
    : "Unavailable";
  byId("workflow-label").className = "badge " + (workflow?.ambiguous ? "partial" : workflow?.label || "");
  byId("workflow-reason").textContent = pipelineClassification
    ? pipelineClassification.reason + " Routing: " + pipelineClassification.routing + "."
    : workflow?.reason || "";
  byId("pipeline-verification").textContent = summary?.pipeline
    ? "Verification: pending / not implemented · decision not evaluated; no verification score is claimed."
    : "";
  byId("original").textContent = summary ? format(summary.originalTokens) : "--";
  byId("prepared").textContent = summary ? format(summary.preparedTokens) : "--";
  byId("saved").textContent = summary ? format(summary.savedTokens) + " (" + summary.savedPercent + "%)" : "--";
  byId("estimator").textContent = summary
    ? "Estimated with " + summary.tokenizer + " (" + summary.tokenMethod + "); these are context estimates, not actual model usage."
    : "";
  byId("suggested-prompt").value = summary?.suggestedPrompt || "";
  const gaps = byId("gaps");
  gaps.replaceChildren();
  const items = summary?.missing?.length ? summary.missing : ["No evidence-class gaps were detected."];
  for (const item of items) {
    const li = document.createElement("li");
    li.textContent = item;
    gaps.append(li);
  }
  for (const name of summary?.namedButAbsent || []) {
    const li = document.createElement("li");
    li.textContent = "Named but absent: " + name;
    gaps.append(li);
  }
  const signals = byId("signals");
  signals.replaceChildren();
  const selected = summary?.selectedSignal;
  if (selected) {
    const row = document.createElement("li");
    row.className = "signal-row";
    const heading = document.createElement("div");
    heading.className = "signal-name";
    heading.textContent = selected.id + " · " + selected.label;
    const finding = document.createElement("div");
    finding.className = "signal-finding";
    finding.textContent = selected.finding;
    row.append(heading, finding);
    signals.append(row);
  } else {
    const row = document.createElement("li");
    row.className = "signal-finding";
    row.textContent = "No context intervention was selected.";
    signals.append(row);
  }
  renderPipelineObservations(summary?.pipeline);
  const suggestions = byId("suggestions");
  suggestions.replaceChildren();
  for (const suggestion of summary?.suggestions || []) {
    const li = document.createElement("li");
    li.textContent = suggestion;
    suggestions.append(li);
  }
  const pending = state.stage === "awaiting-decision";
  byId("update").disabled = !pending;
  byId("go-ahead").disabled = !pending;
  byId("update").classList.toggle("primary", pending && summary?.verdict !== "sufficient");
  byId("go-ahead").classList.toggle("primary", pending && summary?.verdict === "sufficient");
  if (!pending) byId("evidence-form").classList.add("hidden");
  if (state.stage === "active") byId("notice").textContent = "Reduced context was sent to the current conversation.";
  if (state.stage === "completed") byId("notice").textContent = "The approved turn completed.";
  if (state.stage === "cancelled") byId("notice").textContent = "The paste was cancelled and was not sent to the agent.";
  if (state.stage === "missing") byId("notice").textContent = "No active automatic paste review is available.";
}
async function refresh() {
  try { render(await request("/api/state")); }
  catch (error) {
    displayedState = null;
    byId("notice").textContent = error instanceof Error ? error.message : "The review response could not be displayed. Refresh the review before continuing.";
    byId("update").disabled = true;
    byId("go-ahead").disabled = true;
  }
}
byId("go-ahead").addEventListener("click", async () => {
  byId("notice").textContent = "Sending reduced context…";
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  try {
    if (displayedState?.stage !== "awaiting-decision"
      || displayedState.binding === undefined
      || displayedState.pipeline?.projectionDigest === undefined) {
      throw new Error("Refresh the review before continuing; its displayed projection is not bound.");
    }
    render(await request("/api/continue", {
      method: "POST",
      body: JSON.stringify({
        binding: displayedState.binding,
        projectionDigest: displayedState.pipeline.projectionDigest,
      }),
    }));
  }
  catch (error) { byId("notice").textContent = error.message; await refresh(); }
});
byId("update").addEventListener("click", () => {
  byId("evidence-form").classList.remove("hidden");
  byId("evidence").focus();
});
byId("hide-evidence").addEventListener("click", () => byId("evidence-form").classList.add("hidden"));
byId("evidence-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const content = byId("evidence").value;
  byId("notice").textContent = "Adding evidence and rescoring…";
  try {
    render(await request("/api/evidence", { method: "POST", body: JSON.stringify({ content }) }));
    byId("evidence").value = "";
    byId("evidence-form").classList.add("hidden");
    byId("notice").textContent = "Evidence added. Review the updated score before continuing.";
  } catch (error) { byId("notice").textContent = error.message; }
});
void refresh();
</script>
</body>
</html>`;
}

export async function startAutomaticPasteCanvas({ workflow, onContinue }) {
    const token = randomBytes(24).toString("hex");
    const nonce = randomBytes(18).toString("base64");
    let baseUrl = "";
    const server = createServer(async (request, response) => {
        try {
            const url = new URL(request.url || "/", baseUrl || "http://127.0.0.1");
            if (request.method === "GET" && url.pathname === "/") {
                securityHeaders(response, nonce);
                response.statusCode = 200;
                response.setHeader("Content-Type", "text/html; charset=utf-8");
                response.end(html(token, nonce));
                return;
            }
            const suppliedToken = request.headers["x-context-overflow-token"];
            if (suppliedToken !== token) {
                sendJson(response, 403, { error: "Invalid local review token." }, nonce);
                return;
            }
            if (request.method !== "GET" && request.headers.origin !== baseUrl) {
                sendJson(response, 403, { error: "Cross-origin review request refused." }, nonce);
                return;
            }
            if (request.method === "GET" && url.pathname === "/api/state") {
                const state = await workflow.current();
                sendJson(response, 200, state ?? { stage: "missing", summary: null }, nonce);
                return;
            }
            if (request.method === "POST" && url.pathname === "/api/evidence") {
                const body = await readJson(request);
                if (typeof body.content !== "string" || body.content.length === 0) {
                    throw new Error("Paste nonempty evidence before rescoring.");
                }
                sendJson(response, 200, await workflow.addEvidence(body.content), nonce);
                return;
            }
            if (request.method === "POST" && url.pathname === "/api/continue") {
                try {
                    const body = await readJson(request);
                    const prepared = await workflow.continueWithPreparedContext(body, onContinue);
                    sendJson(response, 200, prepared.state, nonce);
                } catch (error) {
                    if (isKnownNotSent(error)) {
                        await workflow.retryAfterSendFailure({ outcome: "not-sent" });
                    }
                    throw error;
                }
                return;
            }
            sendJson(response, 404, { error: "Unknown local review route." }, nonce);
        } catch (error) {
            sendJson(response, 422, { error: error instanceof Error ? error.message : "The local review request failed." }, nonce);
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
        await new Promise((resolve) => server.close(resolve));
        throw new Error("The automatic paste review server did not bind to loopback.");
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
    return {
        url: `${baseUrl}/#${token}`,
        close: () => new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        }),
    };
}
