import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReceiptSummary, ReviewSection } from "@context-overflow/review";
import { bindingKey } from "./api";
import { display, Hash, humanize, Metadata, number, SectionHeading } from "./components";
import { Ledger } from "./Ledger";
import { SourceWorkspace } from "./TextPanel";
import type { SourceView } from "./TextPanel";
import { useReceipt } from "./useReceipt";
import type { ReceiptSession } from "./useReceipt";

function SufficiencyPanel({ summary }: { summary: ReceiptSummary }) {
  const { sufficiency, decision, reasons } = summary.gate;
  const tone = sufficiency.verdict === "sufficient" ? "success" : sufficiency.verdict === "partial" ? "warning" : "danger";
  return <section className={`sufficiency-card is-${sufficiency.verdict}`} aria-labelledby="sufficiency-title">
    <div className="card-title-row">
      <h3 id="sufficiency-title">Evidence sufficiency</h3>
      <span className={`badge ${tone}`}>{decision === "proceed" ? "Proceed" : "Gather more evidence"}</span>
    </div>
    <div className="sufficiency-gauge">
      <strong className="sufficiency-percent">{number(sufficiency.percent)}%</strong>
      <div className="sufficiency-track" role="img"
        aria-label={`Evidence sufficiency ${sufficiency.percent} percent, ${sufficiency.verdict}`}>
        <span className={`sufficiency-fill is-${sufficiency.verdict}`} style={{ width: `${sufficiency.percent}%` }} />
      </div>
    </div>
    <p className="sufficiency-statement">{display(sufficiency.statement)}</p>
    <ul className="sufficiency-requirements">
      {sufficiency.requirements.map((requirement) => <li key={requirement.id} className={`is-${requirement.status}`}>
        <span className="requirement-mark" aria-hidden="true">{requirement.status === "present" ? "✓" : requirement.status === "partial" ? "~" : "✕"}</span>
        <span className="requirement-label">{display(requirement.label)}</span>
        <span className="requirement-weight">{number(requirement.weight)} pts · {humanize(requirement.status)}</span>
        <span className="requirement-finding">{display(requirement.finding)}</span>
        {requirement.nextAction && <span className="requirement-action">{display(requirement.nextAction)}</span>}
      </li>)}
    </ul>
    {sufficiency.namedButAbsent.length > 0 && <div className="named-absent">
      <strong>Named in the evidence, absent from this context:</strong>
      <ul>{sufficiency.namedButAbsent.map((entry) => <li key={entry.reference}>
        <code>{display(entry.reference)}</code> · {number(entry.occurrences)} reference{entry.occurrences === 1 ? "" : "s"}
      </li>)}</ul>
    </div>}
    <details className="token-limitations">
      <summary>How this score is computed</summary>
      <ul>{reasons.map((reason, index) => <li key={index}>{display(reason)}</li>)}</ul>
      <p>{summary.gate.uncertainty}</p>
      <Metadata value={summary.gate.inputs} label="Deterministic gate inputs" />
    </details>
  </section>;
}

function ReceiptOverview({ summary, onWarnings }: { summary: ReceiptSummary; onWarnings: () => void }) {
  const tokenizer = summary.tokenChange.after.tokenizer;
  const delta = summary.tokenChange.delta;
  return <>
    <SufficiencyPanel summary={summary} />
    <div className="metrics-grid">
      <div className="metric"><span className="field-label">Original rendered tokens</span><strong>{number(summary.tokenChange.before.count)}</strong>
        <span>{number(summary.original.utf8Bytes)} original source bytes</span><small>UTF-8 · source content only</small></div>
      <div className="metric prepared"><span className="field-label">Prepared rendered tokens</span><strong>{number(summary.tokenChange.after.count)}</strong>
        <span>{number(summary.prepared.utf8Bytes)} prepared payload bytes</span><small>UTF-8 · includes payload framing</small></div>
      <div className="metric"><span className="field-label">Evidence occurrences</span><strong>{number(summary.counts.evidence)}</strong>
        <span>{number(summary.counts.visibleEvidence)} visible · {number(summary.counts.storedEvidence)} stored only</span><small>Protected, with inspectable provenance</small></div>
      <div className="metric"><span className="field-label">Transformations</span><strong>{number(summary.counts.transformations)}</strong>
        <span>{number(summary.counts.restorations)} restored blocks</span><small>Every current omission can be restored</small></div>
    </div>
    <div className="token-note">
      <span className="badge neutral">{tokenizer.method === "estimate" ? "Token estimate" : "Tokenizer count"}</span>
      <p>Rendered change: <strong>{delta > 0 ? "+" : ""}{number(delta)}</strong> tokens.
        {" "}{display(tokenizer.name)} v{display(tokenizer.version)} · method: {display(tokenizer.method)} · model family: {display(tokenizer.modelFamily)}.
        {" "}These are rendered-context counts, <strong>not actual model usage</strong>.</p>
    </div>
    {tokenizer.limitations.length > 0 && <details className="token-limitations">
      <summary>Counting method & limitations</summary>
      <ul>{tokenizer.limitations.map((limitation, index) => <li key={index}>{display(limitation)}</li>)}</ul>
      <Metadata value={summary.tokenChange} label="Exact token-count metadata" />
    </details>}
    <div className="readiness-grid">
      <section className={`readiness-card ${summary.readiness.status === "ready" ? "is-ready" : "is-blocked"}`} aria-labelledby="readiness-title">
        <div className="card-title-row"><h3 id="readiness-title">Integrity & readiness</h3><span className={`badge ${summary.readiness.status === "ready" ? "success" : "danger"}`}>{humanize(summary.readiness.status)}</span></div>
        <p>The local server validated this receipt’s identity and integrity. Readiness is a separate gate—not your approval.</p>
        {summary.readiness.status === "ready"
          ? <p className="readiness-conclusion">Ready for an explicit human decision. Warnings may still need your attention.</p>
          : <><strong className="readiness-conclusion">Approval is blocked. Readiness reasons:</strong><ul className="readiness-reasons">
            {summary.readiness.reasons.map((reason, index) => <li key={index}>{display(reason)}</li>)}
          </ul></>}
      </section>
      <section className="warning-card" aria-labelledby="warnings-title">
        <div className="card-title-row"><h3 id="warnings-title">Warnings</h3><span className={`badge ${summary.counts.warnings > 0 ? "warning" : "neutral"}`}>{number(summary.counts.warnings)} total</span></div>
        {summary.counts.warnings === 0 ? <p>No warnings in this validated receipt. This does not automatically approve it.</p>
          : <div className="warning-counts">{Object.entries(summary.warningCounts).map(([code, count]) => (
            <button type="button" key={code} className="warning-count" onClick={onWarnings}>
              <span>{humanize(code)}</span><strong>{number(count)}</strong>
            </button>
          ))}</div>}
        <button type="button" className="text-button" onClick={onWarnings}>Inspect warnings & source ranges →</button>
      </section>
    </div>
    <details className="identity-panel">
      <summary><span>Exact review identity</span><span className="identity-summary">Case, digests & generation · revision {number(summary.binding.revision)}</span></summary>
      <p>Actions bind to every value below, including both preparation epochs. A new generation or revision invalidates the previous acknowledgment, even when the bytes are unchanged.</p>
      <div className="identity-grid">
        <Hash label="Current case handle" value={summary.binding.caseHandle} />
        <Hash label="Trusted anchor case handle" value={summary.binding.anchorCaseHandle} />
        <Hash label="Package digest" value={summary.binding.packageDigest} />
        <Hash label="Actual prepared payload digest" value={summary.binding.payloadDigest} />
        <Hash label="Review generation" value={summary.binding.generation} />
        <Hash label="Package ID" value={summary.packageId} />
      </div>
      <p className="quiet">Review revision: {number(summary.binding.revision)} · anchor preparation revision: {number(summary.binding.anchorPreparation.revision)} · case preparation revision: {number(summary.binding.casePreparation.revision)}</p>
      <Metadata value={summary.binding} label="Complete binding, including preparation digests" />
      {summary.decision && <Metadata value={summary.decision} label="Recorded local decision identity" />}
    </details>
  </>;
}

function DecisionPanel({ summary, session }: { summary: ReceiptSummary; session: ReceiptSession }) {
  const acknowledgeId = useId();
  const digestsId = useId();
  const disabled = session.busy || summary.readiness.status !== "ready" || summary.status !== "pending";
  return <section className="decision-section" id="local-decision" aria-labelledby="decision-title">
    <div className="decision-header">
      <div><span className="eyebrow">03 / Your decision</span><h2 id="decision-title">
        {summary.status === "approved" ? "Approved locally. Nothing sent."
          : summary.status === "rejected" ? "Rejected locally. Nothing sent."
            : "Approve the exact receipt. Not a handoff."}
      </h2></div>
      <span className={`badge ${summary.status === "approved" ? "success" : summary.status === "rejected" ? "danger" : "warning"}`}>{summary.status === "pending" ? "Awaiting decision" : humanize(summary.status)}</span>
    </div>
    <p>{summary.status === "approved"
      ? "Your explicit decision was recorded for this exact identity. No coding agent, MCP tool, plugin, model or external service was invoked."
      : summary.status === "rejected"
        ? "Rejection never hands anything off. Reprepare or explicitly reopen if you want a new pending review."
        : "Nothing is approved merely because it is ready. Only the button below records your explicit local approval; it does not send or consume the payload."}</p>
    <div className="decision-digests" id={digestsId}>
      <Hash label={`Exact package digest · generation ${summary.binding.generation} · revision ${summary.binding.revision}`} value={summary.binding.packageDigest} />
      <Hash label="Exact prepared payload digest · including all framing" value={summary.binding.payloadDigest} />
    </div>
    <label className={`acknowledgment ${disabled ? "is-disabled" : ""}`} htmlFor={acknowledgeId}>
      <input id={acknowledgeId} type="checkbox" checked={session.acknowledged} disabled={disabled}
        aria-describedby={digestsId}
        onChange={(event) => session.acknowledge(summary.binding, event.target.checked)} />
      <span>I have inspected this receipt and acknowledge the exact package and payload digests displayed above, at this generation and revision. My approval stays local. Nothing will be sent.</span>
    </label>
    <div className="decision-actions">
      <button type="button" className="button primary" disabled={!session.canApprove}
        onClick={() => { void session.change(summary.binding, { kind: "decision", choice: "approve" }); }}>Approve locally <span aria-hidden="true">✓</span></button>
      <button type="button" className="button danger" disabled={session.busy || summary.status === "rejected"}
        onClick={() => { void session.change(summary.binding, { kind: "decision", choice: "reject" }); }}>{summary.status === "approved" ? "Reject / revoke locally" : "Reject locally"}</button>
      <button type="button" className="button subtle reprepare" disabled={session.busy}
        onClick={() => { void session.change(summary.binding, { kind: "reprepare" }); }}>Reprepare · new pending review</button>
    </div>
    <p className="decision-help">{session.busy ? "A local request is still pending. Approval and changes are disabled until all inspection requests finish."
      : summary.status !== "pending" ? "A decision is already recorded. Reprepare retains restoration choices but creates a new pending review and clears this decision."
        : summary.readiness.status !== "ready" ? "Approval is disabled because readiness is not ready. Inspect the reasons and warnings above."
          : !session.acknowledged ? "Inspect the receipt, then check the acknowledgment to enable approval."
            : "This acknowledgment is bound only to the exact identity displayed above."}</p>
    <p className="action-consequence">Restoring, repreparing, reopening or rejecting can invalidate a previous decision. A browser refresh only reads the current review.</p>
  </section>;
}

function LoadedReceipt({ summary, session }: { summary: ReceiptSummary; session: ReceiptSession }) {
  const [section, setSection] = useState<ReviewSection>(session.initialSection);
  const [ledgerFilter, setLedgerFilter] = useState("");
  const [sourceView, setSourceView] = useState<SourceView>({ mode: "source", sourceId: summary.sources[0]?.id ?? "", opened: false });
  const ledgerHeading = useRef<HTMLHeadingElement>(null);
  const sourceHeading = useRef<HTMLDivElement>(null);
  const receiptHeading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { receiptHeading.current?.focus({ preventScroll: true }); }, []);
  const onSource = (id: string) => {
    if (!summary.sources.some((source) => source.id === id)) return;
    setSourceView({ mode: "source", sourceId: id, opened: true });
    sourceHeading.current?.focus({ preventScroll: true });
    sourceHeading.current?.scrollIntoView({ block: "start" });
  };
  return <>
    <section className="overview" aria-labelledby="receipt-heading">
      <div className="receipt-heading-row">
        <div><span className="eyebrow">Snapshot / Revision {number(summary.binding.revision)}</span><h2 id="receipt-heading" ref={receiptHeading} tabIndex={-1}>Your context receipt</h2></div>
        <div className="badge-group"><span className="badge neutral">{number(summary.counts.sources)} sources</span>
          <span className={`badge ${summary.status === "approved" ? "success" : summary.status === "rejected" ? "danger" : "warning"}`}>{summary.status === "approved" ? "Approved locally. Nothing sent." : summary.status === "rejected" ? "Rejected locally" : "Pending your decision"}</span></div>
      </div>
      <p className="receipt-summary">{display(summary.summary)}</p>
      <nav className="section-links" aria-label="Receipt sections"><a href="#text-inspection">01 Inspect text</a><a href="#receipt-ledger">02 Provenance ledger</a><a href="#local-decision">03 Local decision</a></nav>
      <ReceiptOverview summary={summary} onWarnings={() => {
        setSection("warnings");
        setLedgerFilter("");
        ledgerHeading.current?.focus({ preventScroll: true });
        ledgerHeading.current?.scrollIntoView({ block: "start" });
      }} />
    </section>
    <section className="workspace section-card" id="text-inspection" aria-labelledby="source-heading">
      <div ref={sourceHeading} tabIndex={-1} role="group" aria-label="Source inspection">
        <SectionHeading step="01" title="Inspect the actual text" id="source-heading">Originals, prepared source mappings and the full framed payload.</SectionHeading>
      </div>
      <div className="display-note"><strong>Display escapes ≠ changed source.</strong> Code, logs and metadata are hostile, inert text—never executable HTML or Markdown. ANSI, NUL, carriage returns and bidirectional controls appear as literal <code>\uNNNN</code> escapes. Ranges and hashes describe the unescaped text. Explicit downloads return exact original UTF-8 bytes, not display escapes.</div>
      <SourceWorkspace summary={summary} session={session} view={sourceView} onChange={setSourceView} />
    </section>
    <section className="ledger-section section-card" id="receipt-ledger" aria-labelledby="ledger-heading">
      <div className="section-heading"><span className="step" aria-hidden="true">02</span>
        <div><h2 id="ledger-heading" ref={ledgerHeading} tabIndex={-1}>Follow the provenance</h2><p>A bounded, occurrence-level ledger. Nothing is silently skipped or bulk-loaded.</p></div>
      </div>
      <Ledger summary={summary} session={session} section={section} onSection={setSection} filter={ledgerFilter} onFilter={setLedgerFilter} onSource={onSource} />
    </section>
    <DecisionPanel summary={summary} session={session} />
  </>;
}

export function App() {
  const session = useReceipt();
  const [confirmReopen, setConfirmReopen] = useState(false);
  const reopenButton = useRef<HTMLButtonElement>(null);
  const confirmHeading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { if (confirmReopen) confirmHeading.current?.focus(); }, [confirmReopen]);
  return <div className="app-shell">
    <a className="skip-link" href="#main-content">Skip to receipt</a>
    <header className="site-header">
      <div className="brand"><span className="brand-mark" aria-hidden="true">c<span>o</span></span><div>context overflow<span className="brand-caption">LOCAL RECEIPT & APPROVAL</span></div></div>
      <span className="local-indicator"><span aria-hidden="true" /> Local only</span>
    </header>
    <main id="main-content">
      <section className="hero" aria-labelledby="page-title">
        <div><span className="eyebrow">Know before you trust.</span><h1 id="page-title">Is the answer<br /><span>even in here?</span></h1>
          <p className="hero-description">One number, before the agent answers.<br className="wide-only" /> See what is present, what is cited, and what the failure names but you never supplied.</p></div>
        <div className="hero-receipt" aria-hidden="true"><span>LOCAL CONTEXT RECEIPT</span><div className="receipt-art-line" /><div className="receipt-art-line short" /><div className="receipt-art-rule" /><div className="receipt-art-line" /><strong>you decide<span>✓</span></strong><small>NOTHING SENT</small></div>
      </section>
      <aside className="privacy-note" aria-label="Local-only privacy guarantee">
        <span className="privacy-icon" aria-hidden="true">⌂</span>
        <div><strong>Your context stays on this machine.</strong><p>Data access uses only this page’s same-origin <code>127.0.0.1</code> server. No off-machine requests, models, agents, analytics, telemetry, remote fonts or services. Approval records a local decision; it sends nothing.</p></div>
      </aside>
      <p className="store-note"><strong>One active review per trusted store.</strong> Other tabs and processes can supersede it. Opening or refreshing this page is read-only; it never starts or reopens a review.</p>
      <div className="review-toolbar">
        <div className="live-status" role="status" aria-live="polite" aria-atomic="true">
          {session.loading ? <><span className="loading-dot" aria-hidden="true" />{session.loading}</>
            : session.pending > 0 ? <><span className="loading-dot" aria-hidden="true" />Loading {number(session.pending)} bounded inspection {session.pending === 1 ? "request" : "requests"}… Changes are paused.</>
              : session.error ? "Receipt access paused. No actionable snapshot."
                : session.notice}
        </div>
        <div className="button-group">
          <button type="button" className="button secondary compact" disabled={session.loading !== null} onClick={() => { setConfirmReopen(false); void session.refresh(); }}>Refresh receipt <span className="read-only-label">read-only</span></button>
          <button type="button" ref={reopenButton} className="button subtle compact" disabled={session.busy}
            aria-expanded={confirmReopen} aria-controls="reopen-confirmation"
            onClick={() => setConfirmReopen(!confirmReopen)}>Start / reopen…</button>
        </div>
      </div>
      {confirmReopen && <section className="reopen-confirmation" id="reopen-confirmation" aria-labelledby="reopen-heading">
        <h2 ref={confirmHeading} id="reopen-heading" tabIndex={-1}>Supersede the active review?</h2>
        <p>This explicitly starts a fresh pending review for this store. It supersedes any active review in other tabs or processes and invalidates previous decisions. It is not a read-only refresh.</p>
        <div className="button-group"><button type="button" className="button restore" disabled={session.busy}
          onClick={() => { setConfirmReopen(false); void session.reopen(); }}>Supersede review and reopen</button>
          <button type="button" className="button secondary" onClick={() => { setConfirmReopen(false); reopenButton.current?.focus(); }}>Cancel</button></div>
      </section>}
      {session.error && <section className="error-panel" role="alert">
        <span className="eyebrow">No previous success is assumed</span><h2>{session.error.stale ? "This snapshot is stale." : "The receipt is unavailable."}</h2>
        <p>{display(session.error.message)}</p><p>Previous panels, acknowledgment and approval display have been cleared. Use <strong>Refresh receipt</strong> to retry a read, or <strong>Start / reopen</strong> to explicitly create a fresh review.</p>
        <code className="error-code">{display(session.error.code)}</code>
      </section>}
      {session.summary ? <LoadedReceipt key={bindingKey(session.summary.binding)} summary={session.summary} session={session} />
        : session.loading && <div className="receipt-skeleton" aria-label="Loading current receipt" aria-busy="true"><span /><span /><span /><span /><p>The local server is validating the current snapshot. No decision is actionable while it loads.</p></div>}
    </main>
    <footer className="site-footer"><span>Context Overflow <span aria-hidden="true">/</span> local review surface</span><span>Bounded inspection. Exact retrieval. No handoff.</span></footer>
  </div>;
}
