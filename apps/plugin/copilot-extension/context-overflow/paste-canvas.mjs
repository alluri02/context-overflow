import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

const MAX_REQUEST_BYTES = 1024 * 1024 + 4096;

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
      <div><div class="muted">Evidence sufficiency</div><div id="score" class="score">--%</div></div>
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
    <p id="estimator" class="muted"></p>
    <h2>Selected context action</h2>
    <ul id="signals" class="signal-list"></ul>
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
const token = ${JSON.stringify(token)};
const byId = (id) => document.getElementById(id);
const format = (value) => new Intl.NumberFormat().format(value);
let displayedState = null;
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
  displayedState = state;
  const summary = state.summary;
  byId("score").textContent = summary ? summary.percent + "%" : "--%";
  byId("score").className = "score " + (summary?.verdict || "");
  byId("verdict").textContent = summary ? summary.verdict + " · " + summary.decision : state.stage;
  byId("verdict").className = "badge " + (summary?.verdict || "");
  byId("statement").textContent = summary?.statement || "No active automatic paste review.";
  const workflow = summary?.workflow;
  byId("workflow-label").textContent = workflow
    ? workflow.label + " · " + Math.round(workflow.confidence * 100) + "%" + (workflow.ambiguous ? " · ambiguous" : "")
    : "Unavailable";
  byId("workflow-label").className = "badge " + (workflow?.ambiguous ? "partial" : workflow?.label || "");
  byId("workflow-reason").textContent = workflow?.reason || "";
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
}
async function refresh() {
  try { render(await request("/api/state")); }
  catch (error) { byId("notice").textContent = error.message; }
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
