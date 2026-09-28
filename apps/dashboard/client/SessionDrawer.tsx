import { useEffect, useRef, useState } from "react";
import type { AuditTimelineEvent } from "@context-overflow/observability/dashboard";
import { useSession } from "./hooks.js";
import { Badge, EmptyState, Icon, SIGNALS, SignalBadge, compact, date, footprintChange, humanize, number, shortDigest, shortId } from "./components.js";
import type { IconName } from "./components.js";

function eventIcon(event: AuditTimelineEvent): IconName {
  if (event.type.startsWith("submission.")) return "send";
  if (event.type.startsWith("model-selection.")) return "layers";
  if (event.type === "suggestion.decided") return event.tone === "positive" ? "check" : "close";
  if (event.type === "gate.evaluated") return "shield";
  if (event.type === "evidence.updated") return "refresh";
  if (event.tone === "negative") return "alert";
  if (event.type.startsWith("preparation.")) return "file";
  return "activity";
}

export function SessionDrawer({ id, asOf, onClose }: { id: string; asOf: string; onClose: () => void }) {
  const { data, error, loading, more, loadMore, retry } = useSession(id, asOf);
  const [preparationId, setPreparationId] = useState<string | null>(null);
  const [tab, setTab] = useState<"evidence" | "models" | "timeline" | "decisions">("evidence");
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const original = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButton.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      if (event.key !== "Tab") return;
      const targets = [...(panel.current?.querySelectorAll<HTMLElement>('button:not([disabled]),select,input,a[href],[tabindex="0"]') ?? [])]
        .filter((element) => element.getClientRects().length > 0);
      const first = targets[0];
      const last = targets.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", keydown);
      if (original instanceof HTMLElement && original.isConnected) original.focus();
    };
  }, [onClose]);
  // Each drawer tab is its own panel, so switching starts at that panel's beginning.
  useEffect(() => { panel.current?.scrollTo({ top: 0, left: 0 }); }, [tab]);
  const preparation = data?.preparations.find((item) => item.id === preparationId)
    ?? data?.preparations.findLast((item) => item.missingOrIncompleteEvidence.length > 0)
    ?? data?.preparations.at(-1);
  return <div className="drawer-backdrop" onClick={(event) => { if (event.currentTarget === event.target) onClose(); }}>
    <aside className="session-drawer" role="dialog" aria-modal="true" aria-labelledby="session-detail-title" ref={panel}>
      <header className="drawer-header"><div><span className="eyebrow">SESSION EXPLORER</span><h2 id="session-detail-title">{data?.session.title ?? "Session detail"}</h2><span className="mono muted">{shortId(id)}</span></div><button className="icon-button close-button" ref={closeButton} onClick={onClose} aria-label="Close session details"><Icon name="close"/></button></header>
      {loading && <div className="drawer-loading" role="status"><Icon name="refresh" className="spinning"/><span>Following the audit trail...</span></div>}
      {error !== null && <div className="error-box" role="alert"><Icon name="alert"/><div><strong>Could not read this session</strong><p>{error}</p><button className="button" onClick={retry}>Try again</button></div></div>}
      {data !== null && <>
        <div className="session-meta"><Badge tone={data.session.runMode === "simulated-test" ? "demo" : "neutral"}>{humanize(data.session.runMode)}</Badge><Badge tone={data.session.status === "ended" ? "positive" : "warning"}>{data.session.status === "ended" ? "Recording closed" : humanize(data.session.status)}</Badge><span>{date(data.session.startedAt, true)} UTC</span></div>
        <dl className="session-facts">
          <div><dt>Platform</dt><dd>{humanize(data.session.platform)}</dd></div>
          <div><dt>App version</dt><dd className="mono">{data.session.appVersion}</dd></div>
          <div><dt>Flows</dt><dd>{data.session.flows.length === 0 ? "\u2014" : data.session.flows.map(humanize).join(", ")}</dd></div>
          <div><dt>Recorded events</dt><dd>{number(data.session.eventCount)}</dd></div>
          <div><dt>Last observed</dt><dd>{date(data.session.lastObservedAt, true)} UTC</dd></div>
          <div><dt>Model advice</dt><dd>{data.session.latestModelSelection === null ? "\u2014" : `${data.session.latestModelSelection.action === "recommend-model" ? "Recommend" : data.session.latestModelSelection.action === "gather-evidence" ? "Gather evidence" : "Keep current"} (${humanize(data.session.latestModelSelection.decision)})`}</dd></div>
          <div><dt>Evidence Coverage</dt><dd>{data.session.latestEvidenceCoverage === null ? "\u2014" : `${data.session.latestEvidenceCoverage.coverage === null ? "unscored" : `${data.session.latestEvidenceCoverage.coverage}%`} ${data.session.latestEvidenceCoverage.verdict}`}</dd></div>
        </dl>
        <div className="detail-metrics"><div><span>Estimated reduction</span><strong>{compact(data.session.metrics.reducedTokens)}</strong></div><div><span>User acceptances</span><strong>{data.session.metrics.acceptances}<small> / {data.session.metrics.suggestions} shown</small></strong></div><div><span>Submitted</span><strong>{data.session.metrics.submitted}<small> / {data.session.metrics.submissions} attempts</small></strong></div></div>
        {data.issues.length > 0 && <div className="notice notice-warning"><Icon name="alert" size={18}/><span>{data.issues.length} recording notice{data.issues.length === 1 ? "" : "s"}. This view contains observed metadata, not a completeness guarantee.</span></div>}
        <div className="detail-tabs" role="tablist" aria-label="Session details">
          <button role="tab" aria-selected={tab === "evidence"} onClick={() => setTab("evidence")}>Assessment</button>
          <button role="tab" aria-selected={tab === "models"} onClick={() => setTab("models")}>Models <span>{data.modelSelections.length}</span></button>
          <button role="tab" aria-selected={tab === "timeline"} onClick={() => setTab("timeline")}>Timeline <span>{data.timeline.total}</span></button>
          <button role="tab" aria-selected={tab === "decisions"} onClick={() => setTab("decisions")}>Decisions <span>{data.offers.length}</span></button>
        </div>
        {tab === "evidence" && <section className="detail-content" aria-label="Context assessment details">
          {preparation === undefined ? <EmptyState title="No valid context assessment">This recording does not yet contain a complete pipeline ContextAssessment.</EmptyState> : <>
            <div className="section-heading"><div><h3>Canonical context assessment</h3><p>The exact pipeline assessment bound to the rendered review revision.</p></div><label className="select-label"><span className="sr-only">Assessment revision</span><select value={preparation.id} onChange={(event) => setPreparationId(event.target.value)}>{data.preparations.map((item) => <option key={item.id} value={item.id}>Revision {item.revision} / {shortId(item.workflowId)} / {item.missingOrIncompleteEvidence.length} gap{item.missingOrIncompleteEvidence.length === 1 ? "" : "s"}</option>)}</select></label></div>
            <div className="sufficiency-block"><div><span className="eyebrow">WORKFLOW CLASSIFICATION</span><div className="sufficiency-value">{Math.round(preparation.intentConfidence * 100)}<small>%</small><Badge tone="neutral">{humanize(preparation.classification)}</Badge></div><p>{preparation.reason}{preparation.reasonTruncated && " Classification reason bounded for telemetry."}</p></div></div>
            {preparation.evidenceCoverage !== null && <>
              <div className="sufficiency-block"><div><span className="eyebrow">EVIDENCE COVERAGE V2 / {humanize(preparation.evidenceCoverage.workflow).toUpperCase()}</span><div className="sufficiency-value">{preparation.evidenceCoverage.coverage === null ? "--" : preparation.evidenceCoverage.coverage}<small>%</small><Badge tone={preparation.evidenceCoverage.verdict === "sufficient" ? "positive" : preparation.evidenceCoverage.verdict === "partial" ? "warning" : "negative"}>{preparation.evidenceCoverage.verdict}</Badge></div><p>Sufficient at {preparation.evidenceCoverage.thresholds.sufficient}%, partial at {preparation.evidenceCoverage.thresholds.partial}%. Coverage measures required evidence availability, not model success or change correctness.</p></div></div>
              <table className="requirement-table"><thead><tr><th>Coverage parameter</th><th>Status</th><th>Earned</th></tr></thead><tbody>{preparation.evidenceCoverage.parameters.map((parameter) => <tr key={parameter.id}><td>{humanize(parameter.id)}{parameter.conflict && <> <span className="dot-separator">&middot;</span> conflicting evidence</>}</td><td><Badge tone={parameter.status === "satisfied" ? "positive" : parameter.status === "partial" ? "warning" : parameter.status === "not-applicable" ? "neutral" : "negative"}>{parameter.status}</Badge></td><td className="mono">{parameter.earnedPoints} / {parameter.normalizedWeight}</td></tr>)}</tbody></table>
              <div className="snapshot-grid"><div><span>Evaluated evidence</span><strong>{number(preparation.evidenceCoverage.evaluatedEvidence)}<small> / {number(preparation.evidenceCoverage.totalEvidence)}</small></strong></div><div><span>Failed mandatory gates</span><strong>{preparation.evidenceCoverage.failedGateIds.length}</strong></div><div><span>Gate action</span><strong>{humanize(preparation.evidenceCoverage.action)}</strong></div><div><span>Report</span><strong className="mono">{shortDigest(preparation.evidenceCoverage.reportDigest)}</strong></div></div>
              {preparation.evidenceCoverage.failedGateIds.length > 0 && <p className="fine-print">Failed mandatory gates: {preparation.evidenceCoverage.failedGateIds.map(humanize).join(", ")}. A failed mandatory gate holds the verdict at insufficient regardless of the numeric score.</p>}
              {preparation.evidenceCoverage.evidenceTruncated && <p className="fine-print">The evidence set was bounded, so some occurrences were not evaluated. Unevaluated evidence is not counted as satisfied.</p>}
            </>}
            <div className="token-comparison"><div><span>Original</span><strong>{number(preparation.originalTokens)}</strong><small>estimated tokens</small></div><Icon name="arrow" size={25}/><div className="prepared-number"><span>Final</span><strong>{number(preparation.finalTokens)}</strong><small>estimated tokens</small></div><Badge tone="positive">{footprintChange(preparation.reducedPercent)}</Badge></div>
            <p className="fine-print">{preparation.contributesToSavings ? "Included once in the accepted-context reduction total." : "Not included in accepted-context reduction: no eligible acceptance references this revision."}</p>
            <dl className="session-facts preparation-facts">
              <div><dt>Trigger</dt><dd>{humanize(preparation.trigger)}</dd></div>
              <div><dt>Prepared at</dt><dd>{date(preparation.occurredAt, true)} UTC</dd></div>
              <div><dt>Absolute reduction</dt><dd>{number(preparation.reducedTokens)} tokens</dd></div>
              <div><dt>Supersedes</dt><dd className="mono">{preparation.previousId === null ? "\u2014" : shortId(preparation.previousId)}</dd></div>
            </dl>
            <table className="requirement-table"><thead><tr><th>Context-quality signal</th><th>Evaluation outcome</th></tr></thead><tbody>{preparation.signals.map((signal) => <tr key={signal.id}><td><span className="mono">{signal.id}</span> {SIGNALS[signal.id]}</td><td><SignalBadge hit={signal.hit} outcome={signal.outcome}/></td></tr>)}</tbody></table>
            {preparation.missingOrIncompleteEvidence.length === 0 ? <EmptyState title="No missing assessment facts">This assessment did not report missing or incomplete evidence.</EmptyState> : <div className="issue-list missing-evidence-list">{preparation.missingOrIncompleteEvidence.map((finding) => <article className="issue-row" key={finding.findingId}><span className={`issue-icon ${finding.status === "absent" ? "error" : "warning"}`}><Icon name="alert" size={20}/></span><div><strong>{humanize(finding.requirement)}</strong><p>{finding.description}</p>{finding.suggestedNextEvidence.length > 0 && <><span className="finding-guidance-label">Suggested next evidence</span><ul className="finding-guidance">{finding.suggestedNextEvidence.map((suggestion) => <li key={suggestion}>{suggestion}</li>)}</ul></>}<small><span className="mono">{finding.detectorId}</span> <span className="dot-separator">&middot;</span> <span className="mono">{finding.findingId}</span>{finding.detailsTruncated && <> <span className="dot-separator">&middot;</span> Details bounded for telemetry</>}</small></div><Badge tone={finding.status === "absent" ? "negative" : "warning"}>{finding.status}</Badge></article>)}</div>}
            <div className="snapshot-grid"><div><span>Sources</span><strong>{preparation.sourceCount}</strong></div><div><span>CQ signals hit</span><strong>{preparation.signals.filter((signal) => signal.hit).length} / 7</strong></div><div><span>Evidence gaps</span><strong>{preparation.missingOrIncompleteEvidence.length}</strong></div><div><span>Assessment</span><strong className="mono">{shortDigest(preparation.pipeline.assessmentDigest)}</strong></div></div>
            <div className="recorded-gate"><Icon name="shield"/><div><strong>Immutable pipeline identity</strong><p>{humanize(preparation.pipeline.projectionKind)} <span className="dot-separator">&middot;</span> {preparation.pipeline.reductionPolicyVersion}</p><div className="pipeline-facts"><span>Projection <b className="mono">{shortDigest(preparation.pipeline.projectionDigest)}</b></span><span>Classifier <b className="mono">{preparation.pipeline.classifierVersion}</b></span><span>Analysis <b className="mono">{preparation.pipeline.analysisVersion}</b></span></div><small>Gate decisions and submissions remain separate events in the timeline; the assessment itself is not permission to act.</small></div></div>
          </>}
        </section>}
        {tab === "models" && <section className="detail-content" aria-label="Model selection details"><div className="section-heading"><div><h3>Post-context model advice</h3><p>Advice and host decisions are recorded separately from prompt approval and submission.</p></div></div>{data.modelSelections.length === 0 ? <EmptyState title="No model advice recorded">This session has no observed model-selection assessment.</EmptyState> : <div className="model-selection-list">{[...data.modelSelections].reverse().map((selection) => <article className="model-selection-card" key={selection.adviceId}><div className="model-selection-top"><div><span className="eyebrow">{humanize(selection.promptOrigin)}</span><h4>{selection.action === "recommend-model" ? "Model change suggested" : selection.action === "gather-evidence" ? "Gather evidence first" : "Keep current model"}</h4></div><div className="model-selection-badges"><Badge tone={selection.status === "ready" ? "positive" : "warning"}>{selection.status}</Badge><Badge tone={selection.decision === "accepted" ? "positive" : selection.decision === "unconfirmed" ? "warning" : "neutral"}>{selection.decision}</Badge></div></div><div className="model-route"><div><span>Current</span><strong>{selection.currentModelId ?? "Unknown"}</strong></div><Icon name="arrow" size={19}/><div><span>Recommended</span><strong>{selection.recommendedModelId ?? "No change"}</strong></div></div><ul className="model-reasons">{selection.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul><div className="model-selection-meta"><span>{number(selection.inputTokens.count)} estimated input tokens</span><span>{selection.eligibleModelCount} eligible models{selection.eligibleModelsTruncated ? " (list bounded)" : ""}</span><span>{date(selection.assessedAt, true)} UTC</span>{selection.choice !== null && <span>Choice: {humanize(selection.choice)}</span>}{selection.decisionAt !== null && <span>Decided {date(selection.decisionAt, true)} UTC</span>}{selection.observedCurrentModelId !== null && <span>Observed current <span className="mono">{selection.observedCurrentModelId}</span></span>}</div></article>)}</div>}</section>}
        {tab === "timeline" && <section className="detail-content" aria-label="Event timeline"><div className="section-heading"><div><h3>The decision trail</h3><p>Recorded facts. Explicit links. No inferred successful outcomes.</p></div></div><ol className="timeline">{data.timeline.events.map((event) => <li key={event.id} className={`timeline-item tone-${event.tone}`}><span className="timeline-icon"><Icon name={eventIcon(event)} size={16}/></span><div className="timeline-body"><div className="timeline-top"><strong>{event.title}</strong><time dateTime={event.timestamp}>{new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(event.timestamp))}</time></div><p>{event.description}</p>{event.details.length > 0 && <div className="event-details">{event.details.map((item) => <span key={item.label}>{item.label}: <b>{item.value}</b></span>)}</div>}<span className="event-producer">{humanize(event.producer)}{event.workflowId !== null && <> &middot; <span className="mono">{shortId(event.workflowId)}</span></>}</span></div></li>)}</ol>{data.timeline.nextOffset !== null && <button className="button load-more" disabled={more} onClick={() => { void loadMore(); }}>{more ? "Reading more events..." : `Load more events (${data.timeline.events.length} / ${data.timeline.total})`}</button>}</section>}
        {tab === "decisions" && <section className="detail-content" aria-label="Human decisions"><div className="section-heading"><div><h3>Offers and human choices</h3><p>Acceptance is retained even if the offer is later invalidated.</p></div></div>{data.offers.length === 0 ? <EmptyState title="No presented offers">A preparation or a canvas-open request alone is not an impression.</EmptyState> : <div className="offer-list">{data.offers.map((offer) => <article className="offer-row" key={offer.id}><span className={`offer-symbol ${offer.state}`}><Icon name={offer.state === "accepted" ? "check" : offer.state === "pending" ? "clock" : "file"}/></span><div><strong>Offer <span className="mono">{shortId(offer.id)}</span></strong><p>{humanize(offer.surface)} &middot; {date(offer.presentedAt, true)} UTC{offer.decidedAt !== null && <> <span className="dot-separator">&middot;</span> decided {date(offer.decidedAt, true)} UTC</>}</p><small>{offer.acceptanceKind === null ? "No acceptance recorded" : humanize(offer.acceptanceKind)}{!offer.valid && " / no longer valid"}</small></div><Badge tone={offer.state === "accepted" ? "positive" : offer.state === "pending" ? "neutral" : "warning"}>{offer.state}</Badge></article>)}</div>}</section>}
        {data.issues.length > 0 && <section className="detail-notices"><h3>Recording notices</h3>{data.issues.map((issue, index) => <div className="inline-issue" key={`${issue.code}-${index}`}><Icon name="alert" size={16}/><p>{issue.message}</p></div>)}</section>}
        <footer className="drawer-footer"><Icon name="shield" size={15}/> Metadata only. This dashboard cannot approve, revoke, or send context.</footer>
      </>}
    </aside>
  </div>;
}
