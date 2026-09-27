import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

const MAX_REQUEST_BYTES = 8 * 1024 * 1024 + 4096;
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

function stripHostContext(value) {
    return value.replace(/<(canvas-context|system_reminder)>[\s\S]*?<\/\1>/gi, "").trim();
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
    const evidenceCoverage = pipeline.evidenceCoverage;
    const validEvidenceCoverage = evidenceCoverage === undefined
        || (canvasRecord(evidenceCoverage) && canvasHandle(evidenceCoverage.handle)
            && canvasHash(evidenceCoverage.digest) && evidenceCoverage.schemaVersion === 2
            && canvasHash(evidenceCoverage.reportDigest) && canvasHash(evidenceCoverage.deliveryDigest));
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
        && classification.classifierVersion === "binary-workflow-rules-v2"
        && canvasRecord(pipeline.policy)
        && canvasText(pipeline.policy.classifierVersion)
        && canvasText(pipeline.policy.analysisVersion)
        && canvasText(pipeline.policy.reductionPolicyVersion)
        && validEvidenceCoverage;
}

function canvasPipelineSummary(summary) {
    if (!canvasRecord(summary) || !canvasRecord(summary.assessment)
        || !canvasRecord(summary.projection) || !canvasRecord(summary.classification)
        || !canvasRecord(summary.policy)
        || !canvasRecord(summary.verification) || !canvasRecord(summary.cq)) return false;
    const assessment = summary.assessment;
    const projection = summary.projection;
    const classification = summary.classification;
    const verification = summary.verification;
    const cq = summary.cq;
    const evaluations = cq.evaluations;
    const compression = cq.compression;
    const legacyScore = canvasRecord(summary.legacySufficiency)
        && summary.legacySufficiency.source === "legacy-sufficiency-v1"
        && Number.isSafeInteger(summary.legacySufficiency.percent)
        && ["insufficient", "partial", "sufficient"].includes(summary.legacySufficiency.verdict);
    const evidenceCoverage = summary.evidenceCoverage;
    const gate = summary.gate;
    const delivery = summary.delivery;
    const v2Score = canvasRecord(evidenceCoverage)
        && evidenceCoverage.method === "evidence-coverage-v2"
        && evidenceCoverage.schemaVersion === 2
        && ["available", "invalid"].includes(evidenceCoverage.status)
        && ((Number.isFinite(evidenceCoverage.coverage)
            && evidenceCoverage.coverage >= 0 && evidenceCoverage.coverage <= 100)
          || (evidenceCoverage.coverage === null && evidenceCoverage.verdict === "invalid"))
        && ["invalid", "insufficient", "partial", "sufficient"].includes(evidenceCoverage.verdict)
        && evidenceCoverage.action === (evidenceCoverage.verdict === "sufficient"
            ? "proceed" : evidenceCoverage.verdict === "partial" ? "caution" : "block")
        && canvasHash(evidenceCoverage.reportDigest)
        && canvasRecord(gate) && gate.method === "evidence-coverage-gate-v2"
        && gate.requestedAction === "read"
        && gate.decision === "proceed"
        && gate.enforcement === "advisory"
        && gate.exitCode === 0
        && gate.reportDigest === evidenceCoverage.reportDigest
        && canvasRecord(delivery) && canvasHash(delivery.digest)
        && ["sendable", "blocked"].includes(delivery.status)
        && (delivery.textHash === null || canvasHash(delivery.textHash))
        && ((evidenceCoverage.verdict === "sufficient" || evidenceCoverage.verdict === "partial")
            ? delivery.status === "sendable" && canvasHash(delivery.textHash)
            : delivery.status === "blocked" && delivery.textHash === null);
    return canvasHandle(assessment.handle) && canvasHash(assessment.digest) && assessment.schemaVersion === 1
        && canvasHash(projection.digest) && projection.schemaVersion === 1
        && ["automatic-conversation", "configured-handoff", "manual"].includes(projection.kind)
        && canvasText(projection.policyVersion)
        && (classification.label === "ci_failure" || classification.label === "bug_fix")
        && classification.routing === (classification.label === "ci_failure" ? "ci-failure" : "bug-fix")
        && classification.classifierVersion === "binary-workflow-rules-v2"
        && Number.isFinite(classification.confidence) && classification.confidence >= 0 && classification.confidence <= 1
        && typeof classification.ambiguous === "boolean" && canvasText(classification.reason)
        && legacyScore !== v2Score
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
        || !Number.isFinite(value.summary.percent) || value.summary.percent < 0 || value.summary.percent > 100
        || !["invalid", "insufficient", "partial", "sufficient"].includes(value.summary.verdict)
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
    const summaryScore = canvasRecord(summaryPipeline.evidenceCoverage)
        ? summaryPipeline.evidenceCoverage
        : summaryPipeline.legacySufficiency;
    const summaryPercent = canvasRecord(summaryPipeline.evidenceCoverage)
        && summaryPipeline.evidenceCoverage.coverage === null
        && summaryPipeline.evidenceCoverage.verdict === "invalid"
        ? 0
        : summaryScore?.coverage ?? summaryScore?.percent;
    const scoreMatches = canvasRecord(summaryScore)
        && summaryPercent === value.summary.percent
        && summaryScore.verdict === value.summary.verdict;
    if (statePipeline.assessmentVersion !== 1 || statePipeline.projectionVersion !== 1
        || !canvasHash(statePipeline.assessmentDigest) || !canvasHash(statePipeline.projectionDigest)
        || !["automatic-conversation", "configured-handoff", "manual"].includes(statePipeline.projectionKind)
        || (statePipeline.taskHash !== null && !canvasHash(statePipeline.taskHash))
        || (statePipeline.classification !== "ci_failure" && statePipeline.classification !== "bug_fix")
        || statePipeline.routing !== (statePipeline.classification === "ci_failure" ? "ci-failure" : "bug-fix")
        || statePipeline.classifierVersion !== "binary-workflow-rules-v2"
        || !canvasText(statePipeline.policyVersion)
        || statePipeline.reviewGeneration !== value.binding.generation
        || statePipeline.reviewRevision !== value.binding.revision
        || summaryPipeline.assessment.digest !== statePipeline.assessmentDigest
        || summaryPipeline.projection.digest !== statePipeline.projectionDigest
        || summaryPipeline.projection.kind !== statePipeline.projectionKind
        || !scoreMatches
        || summaryPipeline.classification.label !== statePipeline.classification
        || summaryPipeline.classification.routing !== statePipeline.routing
        || summaryPipeline.classification.classifierVersion !== statePipeline.classifierVersion
        || bindingPipeline.assessment.digest !== statePipeline.assessmentDigest
        || bindingPipeline.projection.digest !== statePipeline.projectionDigest
        || bindingPipeline.task !== statePipeline.taskHash
        || bindingPipeline.classification.label !== statePipeline.classification
        || bindingPipeline.classification.routing !== statePipeline.routing
        || bindingPipeline.classification.classifierVersion !== statePipeline.classifierVersion
        || bindingPipeline.policy.reductionPolicyVersion !== statePipeline.policyVersion
        || (canvasRecord(summaryPipeline.evidenceCoverage)
            && (!canvasRecord(bindingPipeline.evidenceCoverage)
                || bindingPipeline.evidenceCoverage.reportDigest !== summaryPipeline.evidenceCoverage.reportDigest
                || bindingPipeline.evidenceCoverage.deliveryDigest !== summaryPipeline.delivery.digest))) {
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
        if (total > MAX_REQUEST_BYTES) throw new Error("The local review content exceeds the 8 MiB limit.");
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

function html(token, nonce, modelReviewEnabled = false) {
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
button.original-option { background: #21262d; border-color: #30363d; color: #f0f6fc; }
button:disabled { cursor: not-allowed; opacity: .55; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 18px; }
.card > .actions { align-items: stretch; }
.card > .actions > button { flex: 1 1 100%; width: 100%; }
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
.prompt-tools { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 8px; }
.prompt-tools .muted { font-size: 12px; }
.mention-menu { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; padding: 8px; border: 1px solid var(--border-color-default, #30363d); border-radius: 7px; background: var(--background-color-muted, #161b22); }
.mention-menu button { font-size: 12px; }
.terminal-capture { margin-top: 10px; padding: 12px; border: 1px solid var(--border-color-default, #30363d); border-radius: 7px; background: var(--background-color-muted, #161b22); }
.terminal-capture textarea { min-height: 110px; }
.file-picker { margin-top: 10px; padding: 12px; border: 1px solid var(--border-color-default, #30363d); border-radius: 7px; background: var(--background-color-muted, #161b22); }
.file-picker input[type="search"] { width: 100%; margin-top: 6px; padding: 7px 9px; border: 1px solid var(--border-color-default, #30363d); border-radius: 7px; background: var(--background-color-default, #0d1117); color: var(--text-color-default, #f0f6fc); font: inherit; }
.file-results { max-height: 220px; overflow: auto; margin: 8px 0 0; padding: 0; list-style: none; font-family: var(--font-mono, Consolas, monospace); font-size: 12px; }
.file-results li { padding: 3px 0; }
.file-results label { display: flex; gap: 8px; align-items: center; cursor: pointer; overflow-wrap: anywhere; }
.file-kind { color: var(--text-color-muted, #8b949e); font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); }
.attachments { margin-top: 10px; }
.attachment-list { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0 0; padding: 0; list-style: none; }
.attachment-list li { display: inline-flex; align-items: center; gap: 6px; padding: 3px 4px 3px 10px; border: 1px solid var(--border-color-default, #30363d); border-radius: 999px; font-family: var(--font-mono, Consolas, monospace); font-size: 12px; }
.attachment-list button { padding: 0 7px; font-size: 12px; }
.hidden { display: none; }
.notice { margin-top: 12px; min-height: 20px; }
.prompt-help { margin-top: -2px; }
.model-card { margin-top: 18px; padding: 16px; border: 1px solid var(--border-color-default, #30363d); border-radius: 8px; }
.model-catalog { max-height: 220px; overflow: auto; overflow-wrap: anywhere; }
.model-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.model-cost-value { color: var(--true-color-green, #3fb950); font-size: 17px; font-weight: 700; }
@media (max-width: 620px) { .metrics { grid-template-columns: 1fr; } .signal-row { grid-template-columns: 1fr; gap: 3px; } }
</style>
</head>
<body>
<main>
  <h1>Context Overflow</h1>
  <p class="muted">The large paste was intercepted before it entered model context.</p>
  <section class="card" aria-live="polite">
    <div class="score-row">
      <div><div class="muted">Evidence Coverage score</div><div id="score" class="score">--%</div><small id="score-source" class="muted"></small></div>
      <span id="verdict" class="badge">Loading</span>
    </div>
    <p id="statement"></p>
    <h2>Workflow classification</h2>
    <div><span id="workflow-label" class="badge">Loading</span></div>
    <p id="workflow-reason" class="muted"></p>
    <h2>Estimated context</h2>
    <div class="token-flow">
      <span id="original" class="token-number">--</span>
      <span class="token-arrow">-&gt;</span>
      <span id="prepared" class="token-number">--</span>
      <span class="muted">estimated tokens</span>
    </div>
    <div class="metric"><span class="muted">Reduced</span><strong id="saved">--</strong></div>
    <p id="reduction-note" class="muted"></p>
    <p id="estimator" class="muted"></p>
    <h2>Selected context action</h2>
    <ul id="signals" class="signal-list"></ul>
    <h2>Missing and incomplete evidence</h2>
    <ul id="gaps"></ul>
    <h2>Suggested next steps</h2>
    <ol id="suggestions" class="suggestions"></ol>
    <h2>Suggested reduced prompt</h2>
    <p class="muted prompt-help">Edit the prompt, then rescore or continue. Type <code>@</code> to attach files or insert a terminal capture.</p>
    <textarea id="suggested-prompt" class="prompt-preview" aria-label="Suggested reduced prompt" spellcheck="false" maxlength="8388608"></textarea>
    <div class="prompt-tools">
      <button id="mention-toggle" type="button">@ Add evidence</button>
      <span class="muted">Attach files like Copilot's +, or insert terminal output.</span>
    </div>
    <div id="mention-menu" class="mention-menu hidden" role="menu" aria-label="Add evidence">
      <button id="add-file" type="button" role="menuitem">Attach files</button>
      <button id="add-terminal" type="button" role="menuitem">Add terminal output</button>
    </div>
    <input id="file-input" class="hidden" type="file" multiple>
    <div id="file-picker" class="file-picker hidden">
      <label for="file-search"><strong>Attach files</strong></label>
      <input id="file-search" type="search" placeholder="Filter workspace files, for example: src orders" autocomplete="off" spellcheck="false">
      <ul id="file-results" class="file-results" aria-label="Workspace files"></ul>
      <p id="file-picker-note" class="muted">Source files are attached unchanged. Logs and other text are attached as a reduced copy.</p>
      <div class="actions">
        <button id="insert-files" class="primary" type="button" disabled>Attach selected files</button>
        <button id="upload-file" type="button">Upload from this computer…</button>
        <button id="cancel-files" type="button">Cancel</button>
      </div>
    </div>
    <div id="attachments" class="attachments hidden">
      <strong>Attached files</strong>
      <ul id="attachment-list" class="attachment-list" aria-label="Attached files"></ul>
    </div>
    <div id="terminal-capture" class="terminal-capture hidden">
      <label for="terminal-input"><strong>Terminal output</strong></label>
      <textarea id="terminal-input" aria-label="Terminal output" spellcheck="false" maxlength="8388608"></textarea>
      <div class="actions">
        <button id="insert-terminal" class="primary" type="button">Insert terminal output</button>
        <button id="cancel-terminal" type="button">Cancel</button>
      </div>
    </div>
    <section id="model-review" class="model-card hidden" aria-labelledby="model-title">
      <h2 id="model-title">Model suggestion</h2>
      <p>Current host model: <strong id="model-current">Unavailable</strong></p>
      <p>Suggested model: <strong id="model-suggested">Pending</strong></p>
      <ul id="model-reasons"></ul>
      <p id="model-cost" class="muted"></p>
      <div class="model-actions">
        <button id="model-accept" type="button" disabled>Accept model suggestion</button>
        <button id="model-reject" type="button" disabled>Reject suggestion</button>
      </div>
      <p id="model-message" role="status" aria-live="polite"></p>
    </section>
    <h2>What would you like to do?</h2>
    <p class="muted">Choose one option. Rescoring uses the edited prompt and opens a fresh evidence review.</p>
    <div class="actions">
      <button id="go-ahead" class="primary" type="button">Go ahead with edited prompt</button>
      <button id="rescore" class="primary" type="button">Use edited prompt and rescore</button>
      <button id="go-original" class="original-option" type="button">Go ahead with original prompt</button>
    </div>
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
const stripHostContext = ${stripHostContext.toString()};
const token = ${JSON.stringify(token)};
const modelReviewEnabled = ${JSON.stringify(modelReviewEnabled)};
const byId = (id) => document.getElementById(id);
const format = (value) => new Intl.NumberFormat().format(value);
let displayedState = null;
let mentionRange = null;
let modelView = null;
let modelSequence = 0;
let modelPrompt = null;
let modelBusy = false;
let attachedFiles = [];
let attachmentsSeeded = false;
let attachmentsDirty = false;
const pickedPaths = new Set();
let fileQuerySequence = 0;
function invalidateModelAdvice() {
  modelSequence++;
  modelView = null;
  byId("model-accept").disabled = true;
  byId("model-reject").disabled = true;
  byId("model-message").textContent = "Prompt changed. Refresh model advice for this exact edit; the evidence score still describes the last rescore.";
}
function modelInput() {
  if (displayedState?.stage !== "awaiting-decision" || !displayedState.pipeline?.projectionDigest) {
    throw new Error("Refresh the pending review before reviewing models.");
  }
  return { binding: displayedState.binding, projectionDigest: displayedState.pipeline.projectionDigest,
    prompt: stripHostContext(byId("suggested-prompt").value) };
}
function renderModelAdvice(view) {
  if (!view || view.schemaVersion !== 1 || typeof view.adviceId !== "string"
    || !view.result || !Array.isArray(view.availableModels) || !Array.isArray(view.result.reasons)
    || !view.result.inputTokens || !Number.isSafeInteger(view.result.inputTokens.count)
    || view.availableModels.some((item) => !item || typeof item.id !== "string" || typeof item.name !== "string" || typeof item.enabled !== "boolean")) {
    throw new Error("The host model result could not be validated. Refresh model advice.");
  }
  modelView = view;
  const name = (id) => view.availableModels.find((item) => item.id === id)?.name || id;
  byId("model-current").textContent = view.observedCurrentModelId ? name(view.observedCurrentModelId) + " (" + view.observedCurrentModelId + ")" : "Unavailable";
  byId("model-suggested").textContent = view.result.recommendedModelId
    ? name(view.result.recommendedModelId) + " (" + view.result.recommendedModelId + ")"
    : view.result.status === "unavailable" ? "Recommendation unavailable" : "Keep current model";
  const list = byId("model-reasons"); list.replaceChildren();
  for (const text of view.result.reasons) { const item = document.createElement("li"); item.textContent = text; list.append(item); }
  const tokens = view.result.inputTokens.count;
  const original = displayedState.summary.originalTokens;
  const savedTokens = Math.max(0, original - tokens);
  const rate = view.currentModelCostPerMillionTokens;
  const suggestedRate = view.recommendedModelCostPerMillionTokens;
  const dollars = (value) => "$" + Math.abs(value).toFixed(4);
  const cost = byId("model-cost");
  cost.replaceChildren();
  // Rates are the policy's editorial per-token estimates, not billed prices.
  if (rate != null && savedTokens > 0) {
    const amount = document.createElement("strong");
    amount.className = "model-cost-value";
    amount.textContent = dollars(savedTokens * rate / 1_000_000);
    cost.append("AI inference cost reduced by ", amount, " per send by context reduction, at the current model's estimated rate.");
  }
  if (view.result.action === "recommend-model" && view.result.recommendedModelId != null && rate != null && suggestedRate != null) {
    const change = tokens * (suggestedRate - rate) / 1_000_000;
    const line = document.createElement("span");
    line.className = "model-cost-change";
    const amount = document.createElement("strong");
    amount.textContent = dollars(change);
    line.append(document.createElement("br"), "Switching models " + (change > 0 ? "increases" : "reduces") + " estimated input cost by ", amount, " per send.");
    if (change !== 0) cost.append(line);
  }
  byId("model-message").textContent = view.message;
  byId("model-accept").disabled = !view.canAccept || view.decision !== "pending";
  byId("model-reject").disabled = view.decision !== "pending" || view.result.recommendedModelId === null;
}
async function refreshModelAdvice() {
  if (!modelReviewEnabled || modelBusy || displayedState?.stage !== "awaiting-decision") return;
  const sequence = ++modelSequence;
  modelView = null;
  byId("model-accept").disabled = true; byId("model-reject").disabled = true;
  byId("model-message").textContent = "Reading this session's model catalog and evaluating the selected prompt…";
  try {
    const input = modelInput(); modelPrompt = input.prompt;
    const result = await request("/api/model-review", { method: "POST", body: JSON.stringify(input) });
    if (sequence !== modelSequence || modelPrompt !== stripHostContext(byId("suggested-prompt").value)) return;
    renderModelAdvice(result);
  } catch (error) {
    if (sequence === modelSequence) byId("model-message").textContent = error instanceof Error ? error.message : "Model advice is unavailable.";
  }
}
async function decideModel(choice) {
  if (!modelView || modelBusy || modelPrompt !== stripHostContext(byId("suggested-prompt").value)) return;
  const view = modelView;
  const sequence = ++modelSequence;
  modelBusy = true;
  // Prevent prompt dispatch/rescore racing an explicitly accepted host mutation.
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  byId("suggested-prompt").disabled = true;
  byId("model-message").textContent = choice === "accept" ? "Requesting the selected model change…" : "Rejecting suggestion…";
  try {
    const result = await request("/api/model-decision", { method: "POST", body: JSON.stringify({
      ...modelInput(), adviceId: view.adviceId, choice,
    }) });
    if (sequence === modelSequence) renderModelAdvice(result);
  } catch (error) {
    modelView = null;
    byId("model-message").textContent = error instanceof Error ? error.message : "Model decision could not be confirmed. Check the host selector.";
  } finally {
    modelBusy = false; byId("suggested-prompt").disabled = false;
    for (const id of ["go-ahead", "go-original", "rescore", "mention-toggle", "add-file", "upload-file", "add-terminal", "insert-terminal", "cancel-terminal", "cancel-files"]) {
      byId(id).disabled = displayedState?.stage !== "awaiting-decision";
    }
    updateFileSelection();
    renderAttachments();
  }
}
function setHidden(element, hidden) {
  element.classList.toggle("hidden", hidden);
  element.setAttribute?.("aria-hidden", String(hidden));
}
function hideMentionMenu() {
  setHidden(byId("mention-menu"), true);
  mentionRange = null;
}
function showMentionMenu() {
  setHidden(byId("mention-menu"), false);
}
function captureMentionRange() {
  const input = byId("suggested-prompt");
  const cursor = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, cursor);
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!match) {
    mentionRange = null;
    return false;
  }
  mentionRange = {
    start: cursor - match[0].length + (match[1] ? 1 : 0),
    end: cursor,
  };
  return true;
}
function insertEvidence(label, content) {
  const input = byId("suggested-prompt");
  const range = mentionRange ?? {
    start: input.selectionStart ?? input.value.length,
    end: input.selectionEnd ?? input.value.length,
  };
  const block = "\\n\\n[" + label + "]\\n" + content + "\\n";
  const next = input.value.slice(0, range.start) + block + input.value.slice(range.end);
  if (new TextEncoder().encode(next).byteLength > 8 * 1024 * 1024) {
    byId("notice").textContent = "That evidence would exceed the prompt size limit.";
    return false;
  }
  input.value = next;
  const cursor = range.start + block.length;
  input.selectionStart = cursor;
  input.selectionEnd = cursor;
  input.focus();
  input.dispatchEvent(new Event("input", { bubbles: true }));
  hideMentionMenu();
  setHidden(byId("terminal-capture"), true);
  return true;
}
function keepMentionRange() {
  const range = captureMentionRange() ? mentionRange : null;
  hideMentionMenu();
  mentionRange = range;
}
function attachmentPaths() {
  return attachedFiles.map((file) => file.locator);
}
function addChips(chips) {
  let added = 0;
  for (const chip of Array.isArray(chips) ? chips : []) {
    if (!chip || !canvasText(chip.locator) || !canvasText(chip.path)) continue;
    if (attachedFiles.some((entry) => entry.locator === chip.locator)) continue;
    attachedFiles.push({ locator: chip.locator, path: chip.path, lines: chip.lines, mode: chip.mode === "reduce" ? "reduce" : "attach" });
    added++;
  }
  if (added > 0) {
    attachmentsDirty = true;
    if (modelReviewEnabled) invalidateModelAdvice();
  }
  renderAttachments();
  return added;
}
function renderAttachments() {
  const list = byId("attachment-list");
  list.replaceChildren();
  const pending = displayedState?.stage === "awaiting-decision";
  for (const file of attachedFiles) {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = file.path + (Number.isSafeInteger(file.lines) ? " · " + file.lines + " lines" : "");
    const kind = document.createElement("span");
    kind.className = "file-kind";
    kind.textContent = file.mode === "reduce" ? "reduced copy" : "attached";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", "Remove " + file.path);
    remove.disabled = !pending;
    remove.addEventListener("click", () => {
      attachedFiles = attachedFiles.filter((entry) => entry.locator !== file.locator);
      attachmentsDirty = true;
      renderAttachments();
      if (modelReviewEnabled) invalidateModelAdvice();
      byId("notice").textContent = "Attachment removed. Rescore to update the evidence score.";
    });
    item.append(name, kind, remove);
    list.append(item);
  }
  setHidden(byId("attachments"), attachedFiles.length === 0);
}
function updateFileSelection() {
  const count = pickedPaths.size;
  byId("insert-files").textContent = count > 0 ? "Attach " + count + " selected file" + (count === 1 ? "" : "s") : "Attach selected files";
  byId("insert-files").disabled = count === 0 || displayedState?.stage !== "awaiting-decision";
}
function hideFilePicker() {
  pickedPaths.clear();
  updateFileSelection();
  setHidden(byId("file-picker"), true);
}
async function searchWorkspaceFiles() {
  const sequence = ++fileQuerySequence;
  const results = byId("file-results");
  const note = "Source files are attached unchanged. Logs and other text are attached as a reduced copy.";
  try {
    const listing = await request("/api/files?q=" + encodeURIComponent(byId("file-search").value));
    if (sequence !== fileQuerySequence) return;
    results.replaceChildren();
    const files = Array.isArray(listing.files) ? listing.files : [];
    for (const entry of files) {
      if (!entry || typeof entry.path !== "string") continue;
      const item = document.createElement("li");
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = entry.path;
      box.checked = pickedPaths.has(entry.path);
      box.addEventListener("change", () => {
        if (box.checked) pickedPaths.add(entry.path);
        else pickedPaths.delete(entry.path);
        updateFileSelection();
      });
      const name = document.createElement("span");
      name.textContent = entry.path;
      const kind = document.createElement("span");
      kind.className = "file-kind";
      kind.textContent = entry.attachable ? "attach" : "reduced copy";
      label.append(box, name, kind);
      item.append(label);
      results.append(item);
    }
    if (files.length === 0) {
      const item = document.createElement("li");
      item.className = "muted";
      item.textContent = "No matching files.";
      results.append(item);
    }
    byId("file-picker-note").textContent = (listing.truncated ? "Showing the first matches; refine the filter. " : "") + note;
  } catch (error) {
    if (sequence !== fileQuerySequence) return;
    results.replaceChildren();
    byId("file-picker-note").textContent = error instanceof Error ? error.message : "Workspace files are unavailable.";
  }
  updateFileSelection();
}
function selectedFinding(signal) {
  if (signal?.id !== "CQ-06") return signal?.finding || "";
  const count = Number(signal.finding.match(/\d+/)?.[0] || 0);
  return count > 0 ? count + " evidence details are missing." : "Some evidence details are missing.";
}
function humanDecision(value) {
  return value === "gather-more-evidence" ? "gather more evidence" : value;
}
function humanWorkflowReason(value) {
  return String(value || "").replace(/\s*\([^)]*\)\.?$/, ".");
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
  byId("score-source").textContent = summary ? "Authoritative pipeline score" : "";
  byId("verdict").textContent = summary ? summary.verdict + " · " + humanDecision(summary.decision) : state.stage;
  byId("verdict").className = "badge " + (summary?.verdict || "");
  byId("statement").textContent = summary?.statement || "No active automatic paste review.";
  const pipelineClassification = summary?.pipeline?.classification;
  const workflow = pipelineClassification || summary?.workflow;
  byId("workflow-label").textContent = workflow
    ? (pipelineClassification
      ? pipelineClassification.routing + " · "
        + Math.round(pipelineClassification.confidence * 100) + "%"
        + (pipelineClassification.ambiguous ? " · ambiguous" : "")
      : workflow.label.replaceAll("_", "-") + " · " + Math.round(workflow.confidence * 100) + "%"
        + (workflow.ambiguous ? " · ambiguous" : ""))
    : "Unavailable";
  byId("workflow-label").className = "badge " + (workflow?.ambiguous ? "partial" : "neutral");
  byId("workflow-reason").textContent = humanWorkflowReason(pipelineClassification?.reason || workflow?.reason);
  byId("original").textContent = summary ? format(summary.originalTokens) : "--";
  byId("prepared").textContent = summary ? format(summary.preparedTokens) : "--";
  byId("saved").textContent = summary ? format(summary.savedTokens) + " (" + summary.savedPercent + "%)" : "--";
  byId("reduction-note").textContent = summary?.savedTokens === 0
    ? "No safe whole-line reduction was available. Protected evidence is retained byte-exact; only profitable repeated physical lines, explicit success lines, and boilerplate are omitted."
    : "";
  byId("estimator").textContent = summary
    ? "Estimated with " + summary.tokenizer + " (" + summary.tokenMethod + "); these are context estimates, not actual model usage."
    : "";
  byId("suggested-prompt").value = stripHostContext(summary?.suggestedPrompt || "");
  if (modelReviewEnabled) {
    setHidden(byId("model-review"), false);
    invalidateModelAdvice();
    if (state.stage === "awaiting-decision") void refreshModelAdvice();
  }
  const gaps = byId("gaps");
  gaps.replaceChildren();
  const items = summary?.missing?.length ? summary.missing : ["No evidence-class gaps were detected."];
  for (const item of items) {
    const li = document.createElement("li");
    li.textContent = item;
    gaps.append(li);
  }
  if (summary?.namedButAbsent?.length) {
    const li = document.createElement("li");
    li.textContent = "Named files missing - " + summary.namedButAbsent.join(", ");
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
    heading.textContent = selected.label;
    const finding = document.createElement("div");
    finding.className = "signal-finding";
    finding.textContent = selectedFinding(selected);
    row.append(heading, finding);
    signals.append(row);
  } else {
    const row = document.createElement("li");
    row.className = "signal-finding";
    row.textContent = "No context intervention was selected.";
    signals.append(row);
  }
  const suggestions = byId("suggestions");
  suggestions.replaceChildren();
  for (const suggestion of summary?.suggestions || []) {
    const li = document.createElement("li");
    li.textContent = suggestion;
    suggestions.append(li);
  }
  const pending = state.stage === "awaiting-decision";
  if (!attachmentsSeeded && pending) {
    attachmentsSeeded = true;
    attachedFiles = (Array.isArray(state.canvasAttachments) ? state.canvasAttachments : [])
      .filter((file) => canvasText(file?.path))
      .map((file) => ({
        locator: canvasText(file.locator) ? file.locator : file.path,
        path: file.path,
        lines: file.lines,
        mode: file.mode === "reduce" ? "reduce" : "attach",
      }));
  }
  renderAttachments();
  byId("go-original").disabled = !pending;
  byId("rescore").disabled = !pending;
  byId("go-ahead").disabled = !pending;
  byId("mention-toggle").disabled = !pending;
  byId("add-file").disabled = !pending;
  byId("upload-file").disabled = !pending;
  byId("add-terminal").disabled = !pending;
  byId("insert-terminal").disabled = !pending;
  byId("cancel-terminal").disabled = !pending;
  byId("cancel-files").disabled = !pending;
  updateFileSelection();
  if (!pending) {
    hideMentionMenu();
    hideFilePicker();
  }
  byId("go-ahead").classList.toggle("primary", pending);
  byId("go-original").classList.toggle("original-option", true);
  if (state.stage === "active") byId("notice").textContent = "Reduced context was sent to the current conversation.";
  if (state.stage === "completed") byId("notice").textContent = "The approved turn completed.";
  if (state.stage === "cancelled") byId("notice").textContent = "The paste was cancelled and was not sent to the agent.";
  if (state.stage === "missing") byId("notice").textContent = "No active automatic paste review is available.";
}
async function show(state) {
  render(state);
  if (state?.stage !== "awaiting-decision"
    || state.binding === undefined
    || state.pipeline?.projectionDigest === undefined) return;
  try {
    await request("/api/presented", {
      method: "POST",
      body: JSON.stringify({
        binding: state.binding,
        projectionDigest: state.pipeline.projectionDigest,
      }),
    });
  } catch {
    // Audit acknowledgement is optional and must not block the review.
  }
}
async function refresh() {
  try { await show(await request("/api/state")); }
  catch (error) {
    displayedState = null;
    byId("notice").textContent = error instanceof Error ? error.message : "The review response could not be displayed. Refresh the review before continuing.";
    byId("go-original").disabled = true;
    byId("rescore").disabled = true;
    byId("go-ahead").disabled = true;
    byId("mention-toggle").disabled = true;
    byId("add-file").disabled = true;
    byId("upload-file").disabled = true;
    byId("add-terminal").disabled = true;
    byId("insert-files").disabled = true;
  }
}
async function continueReview(path, prompt, message) {
  if (modelBusy) return;
  if (attachmentsDirty) {
    byId("notice").textContent = "The attached files changed. Rescore so the evidence score includes them before continuing.";
    return;
  }
  modelSequence++;
  byId("notice").textContent = message;
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  try {
    if (displayedState?.stage !== "awaiting-decision"
      || displayedState.binding === undefined
      || displayedState.pipeline?.projectionDigest === undefined) {
      throw new Error("Refresh the review before continuing; its displayed projection is not bound.");
    }
    await show(await request(path, {
      method: "POST",
      body: JSON.stringify({
        binding: displayedState.binding,
        projectionDigest: displayedState.pipeline.projectionDigest,
        ...(prompt === undefined ? {} : { prompt }),
        ...(attachedFiles.length === 0 ? {} : { attachments: attachmentPaths() }),
      }),
    }));
  }
  catch (error) { byId("notice").textContent = error.message; await refresh(); }
}
byId("go-original").addEventListener("click", async () => {
  await continueReview("/api/original", undefined, "Sending the original prompt…");
});
byId("go-ahead").addEventListener("click", async () => {
  await continueReview("/api/continue", stripHostContext(byId("suggested-prompt").value), "Sending the edited reduced prompt…");
});
byId("suggested-prompt").addEventListener("input", () => {
  if (modelReviewEnabled) invalidateModelAdvice();
  if (captureMentionRange()) showMentionMenu();
  else hideMentionMenu();
});
byId("suggested-prompt").addEventListener("keydown", (event) => {
  if (event.key === "Escape") hideMentionMenu();
});
byId("mention-toggle").addEventListener("click", () => {
  if (captureMentionRange() || byId("mention-menu").classList.contains("hidden")) showMentionMenu();
  else hideMentionMenu();
});
byId("add-file").addEventListener("click", () => {
  keepMentionRange();
  setHidden(byId("terminal-capture"), true);
  setHidden(byId("file-picker"), false);
  byId("file-search").focus();
  void searchWorkspaceFiles();
});
byId("file-search").addEventListener("input", () => {
  void searchWorkspaceFiles();
});
byId("cancel-files").addEventListener("click", () => {
  hideFilePicker();
});
byId("insert-files").addEventListener("click", async () => {
  const paths = [...pickedPaths];
  if (paths.length === 0 || displayedState?.stage !== "awaiting-decision") return;
  byId("insert-files").disabled = true;
  byId("notice").textContent = "Reading the selected files…";
  try {
    const added = addChips(await request("/api/files", { method: "POST", body: JSON.stringify({ paths }) }));
    hideFilePicker();
    byId("notice").textContent = added + " file" + (added === 1 ? "" : "s") + " attached. Rescore to update the evidence score.";
  } catch (error) {
    byId("notice").textContent = error instanceof Error ? error.message : "The selected files could not be attached.";
    updateFileSelection();
  }
});
byId("upload-file").addEventListener("click", () => {
  byId("file-input").click();
});
byId("file-input").addEventListener("change", async (event) => {
  const files = [...(event.target.files || [])];
  event.target.value = "";
  let added = 0;
  for (const file of files) {
    try {
      const chip = await request("/api/uploads", { method: "POST", body: JSON.stringify({ name: file.name, content: await file.text() }) });
      added += addChips([chip]);
    } catch (error) {
      byId("notice").textContent = (error instanceof Error ? error.message : "The selected file could not be read.") + " (" + file.name + ")";
      return;
    }
  }
  if (added > 0) {
    hideFilePicker();
    byId("notice").textContent = added + " file" + (added === 1 ? "" : "s") + " attached. Rescore to update the evidence score.";
  }
});
byId("add-terminal").addEventListener("click", () => {
  captureMentionRange();
  hideMentionMenu();
  hideFilePicker();
  setHidden(byId("terminal-capture"), false);
  byId("terminal-input").focus();
});
byId("cancel-terminal").addEventListener("click", () => {
  setHidden(byId("terminal-capture"), true);
  byId("terminal-input").value = "";
});
byId("insert-terminal").addEventListener("click", () => {
  const content = byId("terminal-input").value;
  if (content.trim().length === 0) {
    byId("notice").textContent = "Paste terminal output before inserting it.";
    return;
  }
  if (insertEvidence("Terminal output", content)) {
    byId("terminal-input").value = "";
    byId("notice").textContent = "Terminal output inserted. Rescore to update the evidence score.";
  }
});
byId("rescore").addEventListener("click", async () => {
  if (modelBusy) return;
  modelSequence++;
  const prompt = stripHostContext(byId("suggested-prompt").value);
  if (prompt.trim().length === 0) {
    byId("notice").textContent = "Add content to the reduced prompt before rescoring.";
    return;
  }
  byId("notice").textContent = "Rescoring the edited prompt…";
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  try {
    await show(await request("/api/rescore", { method: "POST", body: JSON.stringify({ prompt, attachments: attachmentPaths() }) }));
    attachmentsDirty = false;
    renderAttachments();
    byId("notice").textContent = "Prompt rescored. Review the updated receipt before continuing.";
  } catch (error) { byId("notice").textContent = error.message; await refresh(); }
});
if (modelReviewEnabled) {
  byId("model-accept").addEventListener("click", () => { void decideModel("accept"); });
  byId("model-reject").addEventListener("click", () => { void decideModel("reject"); });
}
void refresh();
</script>
</body>
</html>`;
}

export async function startAutomaticPasteCanvas({ workflow, onContinue, modelReview }) {
    const token = randomBytes(24).toString("hex");
    const nonce = randomBytes(18).toString("base64");
    let baseUrl = "";
    let mutation = false;
    const server = createServer(async (request, response) => {
      let ownsMutation = false;
        try {
            const url = new URL(request.url || "/", baseUrl || "http://127.0.0.1");
            if (request.method === "GET" && url.pathname === "/") {
                securityHeaders(response, nonce);
                response.statusCode = 200;
                response.setHeader("Content-Type", "text/html; charset=utf-8");
                response.end(html(token, nonce, modelReview !== undefined));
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
            if (request.method === "GET" && url.pathname === "/api/files") {
                if (typeof workflow.listWorkspaceFiles !== "function") {
                    throw new Error("Workspace file selection is unavailable in this host.");
                }
                sendJson(response, 200, await workflow.listWorkspaceFiles(url.searchParams.get("q") ?? ""), nonce);
                return;
            }
              if (request.method === "POST" && mutation) {
                sendJson(response, 409, { error: "A review operation is in progress. Wait before trying another decision." }, nonce);
                return;
              }
              if (request.method === "POST") { mutation = true; ownsMutation = true; }
              if (request.method === "POST" && (url.pathname === "/api/model-review" || url.pathname === "/api/model-decision")) {
                if (!modelReview) throw new Error("Model review is unavailable in this host.");
                const body = await readJson(request);
                if (url.pathname === "/api/model-review") {
                  sendJson(response, 200, await modelReview.refresh(body), nonce);
                } else {
                  const { adviceId, choice, ...input } = body;
                  sendJson(response, 200, await modelReview.decide(input, { adviceId, choice }), nonce);
                }
                return;
              }
            if (request.method === "POST" && url.pathname === "/api/presented") {
                const body = await readJson(request);
                await workflow.recordPresented(body);
                sendJson(response, 200, { recorded: true }, nonce);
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
            if (request.method === "POST" && url.pathname === "/api/files") {
                const body = await readJson(request);
                if (typeof workflow.describeAttachments !== "function") {
                    throw new Error("Attaching files is unavailable in this host.");
                }
                if (!Array.isArray(body.paths) || body.paths.length === 0) {
                    throw new Error("Choose at least one workspace file.");
                }
                sendJson(response, 200, await workflow.describeAttachments(body.paths), nonce);
                return;
            }
            if (request.method === "POST" && url.pathname === "/api/uploads") {
                const body = await readJson(request);
                if (typeof workflow.storeUpload !== "function") {
                    throw new Error("Uploading files is unavailable in this host.");
                }
                if (typeof body.name !== "string" || typeof body.content !== "string") {
                    throw new Error("Choose a text file to upload.");
                }
                sendJson(response, 200, await workflow.storeUpload(body.name, body.content), nonce);
                return;
            }
            if (request.method === "POST" && url.pathname === "/api/rescore") {
                const body = await readJson(request);
                if (typeof body.prompt !== "string" || body.prompt.trim().length === 0) {
                    throw new Error("Edit the reduced prompt before rescoring.");
                }
                const attachments = Array.isArray(body.attachments) ? body.attachments : [];
                sendJson(response, 200, await workflow.rescoreEditedPrompt(body.prompt, attachments), nonce);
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
            if (request.method === "POST" && url.pathname === "/api/original") {
                try {
                    const body = await readJson(request);
                    const prepared = await workflow.continueWithOriginalPrompt(body, onContinue);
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
        } finally {
          // Only the request that acquired the mutation guard may release it.
            if (ownsMutation) mutation = false;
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
          modelReview?.close();
            server.close((error) => error ? reject(error) : resolve());
        }),
    };
}
