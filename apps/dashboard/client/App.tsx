import { useCallback, useEffect, useMemo, useState } from "react";
import type { AuditDashboardData, AuditModeFilter } from "@context-overflow/observability/dashboard";
import { initialMode } from "./api.js";
import type { Filters } from "./api.js";
import { useDashboard } from "./hooks.js";
import { Badge, DecisionMix, EmptyState, Icon, ReasonList, SIGNALS, SessionTable, Skeleton, TrendChart, compact, date, footprintChange, humanize, milliseconds, number, percent } from "./components.js";
import type { IconName } from "./components.js";
import { SessionDrawer } from "./SessionDrawer.js";

type View = "overview" | "sessions" | "health";
type Contribution = "all" | "accepted" | "offers" | "issues";
const NAV: { id: View; label: string; icon: IconName }[] = [
  { id: "overview", label: "Overview", icon: "grid" }, { id: "sessions", label: "Sessions", icon: "sessions" },
  { id: "health", label: "Data health", icon: "shield" },
];
const MODES: { value: AuditModeFilter; label: string }[] = [
  { value: "simulated-test", label: "Demo / simulated" }, { value: "interactive", label: "Interactive sessions" },
  { value: "offline-eval", label: "Offline evaluation" }, { value: "live-eval", label: "Live evaluation" }, { value: "all", label: "All recording modes" },
];

function exportMetrics(data: AuditDashboardData): void {
  const report = {
    metricDefinitionVersion: data.metricDefinitionVersion, asOf: data.asOf, generatedAt: data.generatedAt, filters: data.filters,
    source: data.source, counting: data.counting, availableModes: data.availableModes,
    metrics: data.metrics, assessment: data.assessment, evidenceCoverage: data.evidenceCoverage,
    modelSelection: data.modelSelection,
    reasons: data.reasons, trend: data.trend, quality: data.quality,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `context-overflow-metrics-${data.asOf.slice(0, 10)}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function MetricCards({ data, inspect }: { data: AuditDashboardData; inspect: (filter: Contribution) => void }) {
  const metrics = data.metrics;
  const unavailable = data.quality.status === "unavailable" || (data.quality.includedSessions === 0 && data.quality.issues.length > 0);
  const cards: { title: string; value: string; detail: string; icon: IconName; filter: Contribution; className: string }[] = [
    { title: "Estimated tokens reduced", value: compact(metrics.reducedTokens), detail: footprintChange(metrics.reductionPercent, "weighted "), icon: "layers", filter: "accepted", className: "purple" },
    { title: "User acceptances", value: number(metrics.acceptances), detail: `${number(metrics.acceptedContexts)} distinct accepted contexts`, icon: "check", filter: "accepted", className: "teal" },
    { title: "Suggestion acceptance", value: percent(metrics.acceptanceRate), detail: `${number(metrics.acceptances)} accepted / ${number(metrics.suggestions)} shown`, icon: "activity", filter: "offers", className: "blue" },
    { title: "Recorded sessions", value: number(metrics.sessions), detail: `${number(metrics.workflows)} workflows / ${number(metrics.assessments)} assessments`, icon: "sessions", filter: "all", className: "amber" },
  ];
  return <div className="metric-grid">{cards.map((card) => <button className={`metric-card metric-${card.className}`} key={card.title} onClick={() => inspect(card.filter)} aria-label={`${card.title}: ${unavailable ? "unavailable" : card.value}. View contributing sessions`}>
    <div className="metric-top"><span>{card.title}</span><span className="metric-icon"><Icon name={card.icon} size={18}/></span></div><strong className="metric-value">{unavailable ? "--" : card.value}</strong><div className="metric-bottom"><span>{unavailable ? "Audit data is incomplete" : card.detail}</span><Icon name="arrow" size={15}/></div>
  </button>)}</div>;
}

function AssessmentOverview({ data }: { data: AuditDashboardData }) {
  const assessment = data.assessment;
  return <section className="panel assessment-panel">
    <div className="panel-heading"><div><h2>Context assessment</h2><p>Latest canonical assessment per workflow. Signal hits are observations, not pass/fail scores.</p></div><Badge>{assessment.workflows} workflows</Badge></div>
    {assessment.workflows === 0 ? <EmptyState title="No context assessments">A completed pipeline assessment will populate classification, CQ signals, and evidence gaps.</EmptyState> : <>
      <div className="assessment-content">
        <div className="assessment-summary-grid">
          {assessment.classifications.map((row) => <div className="health-card" key={row.classification}><span>{humanize(row.classification)}</span><strong>{number(row.count)}</strong><small>latest workflow assessments</small></div>)}
          <div className="health-card"><span>Average intent confidence</span><strong>{percent(assessment.averageIntentConfidence === null ? null : assessment.averageIntentConfidence * 100)}</strong><small>classifier confidence, not answer confidence</small></div>
          <div className="health-card"><span>Missing / incomplete facts</span><strong>{number(assessment.missingEvidence.reduce((sum, row) => sum + row.count, 0))}</strong><small>latest workflow assessments</small></div>
        </div>
        <div className="assessment-signals">
          <div className="assessment-subheading"><div><h3>Context-quality signals</h3><p>Observed across the latest assessment for each workflow.</p></div><span>{assessment.signals.length} signals</span></div>
          <div className="assessment-table-scroll"><table className="assessment-signal-table"><thead><tr><th>Signal</th><th>Hit workflows</th><th>Coverage</th></tr></thead><tbody>{assessment.signals.map((signal) => {
            const coverage = signal.workflows === 0 ? null : signal.hits / signal.workflows * 100;
            return <tr key={signal.id}><td><span className="signal-name"><span className="signal-code">{signal.id}</span><span>{SIGNALS[signal.id]}</span></span></td><td><strong>{number(signal.hits)}</strong><span> / {number(signal.workflows)}</span></td><td><span className="signal-coverage"><span className="signal-track"><i style={{ width: `${coverage ?? 0}%` }}/></span><strong>{percent(coverage)}</strong></span></td></tr>;
          })}</tbody></table></div>
        </div>
      </div>
      {assessment.missingEvidence.length > 0 && <div className="panel-footnote"><Icon name="alert" size={14}/> Most frequent current gap: {humanize(assessment.missingEvidence[0]?.requirement ?? "unknown")} ({assessment.missingEvidence[0]?.status}, {assessment.missingEvidence[0]?.count})</div>}
    </>}
  </section>;
}

function EvidenceCoverageOverview({ data }: { data: AuditDashboardData }) {
  const coverage = data.evidenceCoverage;
  const worst = coverage.parameters.find((row) => row.absent + row.conflicting > 0);
  return <section className="panel assessment-panel">
    <div className="panel-heading"><div><h2>Evidence Coverage</h2><p>Evidence Coverage v2 measures required evidence availability, not model success, change correctness, or regression safety.</p></div><Badge>{number(coverage.assessments)} reports</Badge></div>
    {coverage.assessments === 0 ? <EmptyState title="No Evidence Coverage reports">{coverage.unscored === 0 ? "A completed pipeline preparation will record its Evidence Coverage score, verdict, and parameter statuses." : `${number(coverage.unscored)} preparation(s) recorded no Evidence Coverage report. An absent measurement is not counted as a low score.`}</EmptyState> : <>
      <div className="assessment-content">
        <div className="assessment-summary-grid">
          <div className="health-card"><span>Average coverage</span><strong>{percent(coverage.averageCoverage)}</strong><small>{number(coverage.scored)} scored &middot; {number(coverage.unscored)} without a report</small></div>
          <div className="health-card"><span>Accepted average</span><strong>{percent(coverage.acceptedAverageCoverage)}</strong><small>contexts a user actually accepted</small></div>
          <div className="health-card"><span>Sufficient</span><strong>{number(coverage.verdicts.sufficient)}</strong><small>{number(coverage.verdicts.partial)} partial &middot; {number(coverage.verdicts.insufficient)} insufficient &middot; {number(coverage.verdicts.invalid)} invalid</small></div>
          <div className="health-card"><span>Blocking actions</span><strong>{number(coverage.actions.block)}</strong><small>{number(coverage.actions.caution)} caution &middot; {number(coverage.actions.proceed)} proceed</small></div>
          {coverage.workflows.map((row) => <div className="health-card" key={row.workflow}><span>{humanize(row.workflow)} profile</span><strong>{number(row.count)}</strong><small>reports scored against this profile</small></div>)}
          <div className="health-card"><span>Coverage after more evidence</span><strong>{coverage.averageCoverageGain === null ? "--" : `${coverage.averageCoverageGain > 0 ? "+" : ""}${coverage.averageCoverageGain.toFixed(1)}`}</strong><small>{number(coverage.improvedWorkflows)} improved &middot; {number(coverage.unchangedWorkflows)} unchanged &middot; {number(coverage.regressedWorkflows)} regressed</small></div>
          <div className="health-card"><span>Gates explained by a report</span><strong>{number(coverage.gates.explained)}</strong><small>of {number(coverage.gates.evaluated)} recorded write gates</small></div>
          <div className="health-card"><span>Conflicting evidence</span><strong>{number(coverage.conflicted)}</strong><small>{number(coverage.integrityFailures)} invalid &middot; {number(coverage.truncatedEvidenceSets)} truncated evidence set(s)</small></div>
        </div>
        <div className="assessment-signals">
          <div className="assessment-subheading"><div><h3>Coverage parameters</h3><p>Status of every scored parameter across the recorded reports.</p></div><span>{coverage.parameters.length} parameters</span></div>
          <div className="assessment-table-scroll"><table className="assessment-signal-table"><thead><tr><th>Parameter</th><th>Satisfied</th><th>Average earned</th></tr></thead><tbody>{coverage.parameters.map((row) => <tr key={row.id}>
            <td><span className="signal-name"><span>{humanize(row.id)}</span><small>{number(row.partial)} partial &middot; {number(row.absent)} absent &middot; {number(row.conflicting)} conflicting &middot; {number(row.notApplicable)} n/a</small></span></td>
            <td><strong>{number(row.satisfied)}</strong><span> / {number(row.assessments)}</span></td>
            <td><span className="signal-coverage"><span className="signal-track"><i style={{ width: `${row.averageEarnedPercent ?? 0}%` }}/></span><strong>{percent(row.averageEarnedPercent)}</strong></span></td>
          </tr>)}</tbody></table></div>
        </div>
      </div>
      {coverage.failedGates.length > 0
        ? <div className="panel-footnote"><Icon name="alert" size={14}/> Most frequent failed mandatory gate: {humanize(coverage.failedGates[0]?.id ?? "unknown")} ({number(coverage.failedGates[0]?.count ?? 0)} report(s))</div>
        : worst !== undefined
          ? <div className="panel-footnote"><Icon name="alert" size={14}/> Weakest parameter: {humanize(worst.id)} ({number(worst.absent)} absent, {number(worst.conflicting)} conflicting)</div>
          : <div className="panel-footnote"><Icon name="shield" size={14}/> No mandatory Evidence Coverage gate failed in this population.</div>}
    </>}
  </section>;
}

function ModelSelectionOverview({ data }: { data: AuditDashboardData }) {
  const model = data.modelSelection;
  return <section className="panel assessment-panel">
    <div className="panel-heading"><div><h2>Model selection</h2><p>Post-context model advice. Suggestions never approve or send a prompt automatically.</p></div><Badge>{model.assessments} assessments</Badge></div>
    {model.assessments === 0 ? <EmptyState title="No model-selection records">Model advice will appear after the host runs the post-context selection stage.</EmptyState> : <>
      <div className="assessment-content">
        <div className="assessment-summary-grid">
          <div className="health-card"><span>Ready assessments</span><strong>{number(model.ready)}</strong><small>host advice observed and complete</small></div>
          <div className="health-card"><span>Model recommendations</span><strong>{number(model.recommendations)}</strong><small>suggested a different eligible model</small></div>
          <div className="health-card"><span>Keep current</span><strong>{number(model.keepCurrent)}</strong><small>current model remained the recommendation</small></div>
          <div className="health-card"><span>Gather evidence first</span><strong>{number(model.gatherEvidence)}</strong><small>advised more context before selecting</small></div>
          <div className="health-card"><span>Unavailable</span><strong>{number(model.unavailable)}</strong><small>host metadata or advice unavailable</small></div>
          <div className="health-card"><span>Confirmed changes</span><strong>{number(model.decisions.accepted)}</strong><small>{number(model.decisions.rejected)} rejected / {number(model.decisions.unconfirmed)} unconfirmed / {number(model.decisions.unavailable)} unavailable / {number(model.decisions.pending)} pending</small></div>
        </div>
      </div>
      <div className="panel-footnote"><Icon name="shield" size={14}/> Model selection is advisory and remains separate from evidence sufficiency, acceptance, and submission.</div>
    </>}
  </section>;
}

function OperationsOverview({ data }: { data: AuditDashboardData }) {
  const metrics = data.metrics;
  const latency = metrics.preparationLatency;
  return <section className="panel assessment-panel">
    <div className="panel-heading"><div><h2>Preparation &amp; delivery</h2><p>Latency, gate decisions, and submission accounting. Outcome and delivery state are separate axes and are not summed.</p></div><Badge>{number(latency.samples)} timed</Badge></div>
    <div className="assessment-content">
      <div className="assessment-summary-grid">
        <div className="health-card"><span>Preparation latency (p50)</span><strong>{milliseconds(latency.p50Ms)}</strong><small>p95 {milliseconds(latency.p95Ms)} &middot; {number(latency.samples)} samples</small></div>
        <div className="health-card"><span>Gate decisions</span><strong>{number(metrics.gates.allow)}</strong><small>allowed &middot; {number(metrics.gates.caution)} caution &middot; {number(metrics.gates.deny)} deny</small></div>
        <div className="health-card"><span>Submission outcomes</span><strong>{number(metrics.submissions)}</strong><small>{number(metrics.failedSubmissions)} failed &middot; {number(metrics.cancelledSubmissions)} cancelled</small></div>
        <div className="health-card"><span>Delivery state</span><strong>{number(metrics.submitted)}</strong><small>submitted &middot; {number(metrics.unknownSubmissions)} unknown</small></div>
        <div className="health-card"><span>Evidence updates</span><strong>{number(metrics.evidenceUpdates)}</strong><small>assessment revisions from new evidence</small></div>
      </div>
    </div>
    <div className="panel-footnote"><Icon name="file" size={14}/> Submission outcomes count recorded results; delivery state describes what the host reported sending. Missing outcomes stay unknown.</div>
  </section>;
}

function ReasonsPanel({ data }: { data: AuditDashboardData }) {
  return <section className="panel assessment-panel">
    <div className="panel-heading"><div><h2>Recorded reason codes</h2><p>Why gate, submission, and selection outcomes were held back or left undecided. Recorded facts only.</p></div><Badge>{number(data.reasons.length)} codes</Badge></div>
    {data.reasons.length === 0 ? <EmptyState title="No recorded reason codes">This population reported no gate, submission, or selection reason codes.</EmptyState> : <ReasonList reasons={data.reasons}/>}
  </section>;
}

function QualityStrip({ data, go }: { data: AuditDashboardData; go: () => void }) {
  const quality = data.quality;
  if (quality.status === "complete") return null;
  const copy = quality.status === "empty"
    ? { tone: "neutral" as const, icon: "layers" as IconName, title: "No sessions in this population", body: "Nothing was recorded for this mode and date range. No values are inferred from an empty population." }
    : quality.status === "unavailable"
      ? { tone: "negative" as const, icon: "alert" as IconName, title: "Audit data is unavailable", body: "The audit reader could not produce metrics for this population. Displayed totals are withheld rather than estimated." }
      : { tone: "warning" as const, icon: "shield" as IconName, title: `Partially readable: ${number(quality.includedSessions)} of ${number(quality.totalSessions)} sessions included`, body: `${number(quality.affectedSessions)} session(s) carry recording notices and ${number(quality.excludedWorkflows)} workflow(s) are excluded. Missing records stay missing.` };
  return <div className={`quality-strip quality-${quality.status}`}><span className="quality-symbol"><Icon name={copy.icon} size={20}/></span><div><strong>{copy.title}</strong><p>{copy.body}</p></div><button className="text-button" onClick={go}>Inspect data health <Icon name="arrow" size={15}/></button></div>;
}

function HealthView({ data, open }: { data: AuditDashboardData; open: (id: string) => void }) {
  const quality = data.quality;
  const metrics = data.metrics;
  return <>
    <div className="health-grid">
      {[["Sessions included", number(quality.includedSessions), `${number(quality.totalSessions)} total in this population`], ["Readable records", number(quality.validRecords), `${number(quality.totalRecords)} records encountered`], ["Recording notices", number(quality.issues.length), `${number(quality.affectedSessions)} affected sessions`], ["Replay duplicates", number(quality.duplicateEvents), "Excluded from duplicate counting"], ["Excluded workflows", number(metrics.excludedWorkflows), "Inconsistent references are not counted"]].map(([label, value, note]) => <div className="health-card" key={label}><span>{label}</span><strong>{value}</strong><small>{note}</small></div>)}
    </div>
    <section className="panel"><div className="panel-heading"><div><h2>Audit data quality</h2><p>Missing records stay missing. Unknown outcomes stay unknown.</p></div><Badge tone={quality.status === "complete" ? "positive" : quality.status === "empty" ? "neutral" : "warning"}>{quality.status}</Badge></div>
      {quality.issues.length === 0 ? <EmptyState title={quality.status === "empty" ? "No recordings in this population" : "No recording issues detected"}>{quality.status === "empty" ? "Select another recording mode or add valid session files to the configured root." : "The selected records satisfy the audit reader's structural and correlation rules. This is not a judgment of answer correctness."}</EmptyState> : <div className="issue-list">{quality.issues.map((issue, index) => <article className="issue-row" key={`${issue.code}-${issue.sessionId}-${index}`}><span className={`issue-icon ${issue.severity}`}><Icon name="alert" size={20}/></span><div><strong>{humanize(issue.code)}</strong><p>{issue.message}</p><small>{issue.workflowId !== null ? `Workflow ${issue.workflowId.slice(0, 8)}` : "Recording-level notice"}</small></div>{issue.sessionId !== null && data.sessions.some((session) => session.id === issue.sessionId) && <button className="text-button" onClick={() => { if (issue.sessionId !== null) open(issue.sessionId); }}>Inspect <Icon name="arrow" size={15}/></button>}</article>)}</div>}
    </section>
    <section className="panel methodology"><span className="method-icon"><Icon name="shield" size={26}/></span><div><h3>Private files. Honest accounting.</h3><p>Original and prepared counts use the same <span className="mono">{data.counting.basis}</span> {data.counting.method} accounting. Re-offering a context does not count its reduction twice. An acceptance is not a successful send, and a successful send is not a verified fix.</p><div className="method-tags"><Badge>Schema v1</Badge><Badge>Read-only</Badge><Badge>No remote analytics</Badge></div></div></section>
  </>;
}

export default function App() {
  const [view, setView] = useState<View>("overview");
  const [filters, setFilters] = useState<Filters>(() => ({
    mode: initialMode(), from: "", to: "", fromTime: "", toTime: "",
  }));
  const [search, setSearch] = useState("");
  const [contribution, setContribution] = useState<Contribution>("all");
  const [sort, setSort] = useState<"recent" | "reduction" | "acceptances">("recent");
  const [menu, setMenu] = useState(false);
  const [selection, setSelection] = useState<{ id: string; asOf: string } | null>(null);
  const { data, revalidating, error, refresh } = useDashboard(filters);
  // Each view is a separate page, so it opens at its own beginning rather than inheriting
  // how far the previous one was scrolled.
  useEffect(() => { window.scrollTo({ top: 0, left: 0 }); }, [view]);
  const closeSelection = useCallback(() => setSelection(null), []);
  const openSession = (id: string) => { if (data !== null) setSelection({ id, asOf: data.asOf }); };
  const navigate = (next: View) => { setView(next); setMenu(false); };
  const inspect = (next: Contribution) => { setContribution(next); setSearch(""); navigate("sessions"); };
  const sessions = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const result = (data?.sessions ?? []).filter((session) =>
      `${session.id} ${session.title} ${session.host} ${session.status}`.toLowerCase().includes(needle)
      && (contribution === "all" || (contribution === "accepted" && session.metrics.acceptedContexts > 0)
        || (contribution === "offers" && session.metrics.suggestions > 0) || (contribution === "issues" && session.issueCount > 0)));
    return result.sort((a, b) => sort === "reduction" ? b.metrics.reducedTokens - a.metrics.reducedTokens
      : sort === "acceptances" ? b.metrics.acceptances - a.metrics.acceptances : Date.parse(b.startedAt) - Date.parse(a.startedAt));
  }, [data, search, contribution, sort]);
  const title = view === "overview" ? "Session observatory" : view === "sessions" ? "Session explorer" : "Data health";
  const description = view === "overview" ? null
    : view === "sessions" ? "Every recorded interaction, with the numbers behind it."
      : "A clear view of what is known, missing, and excluded.";
  const simulated = filters.mode === "simulated-test";
  const mixed = filters.mode === "all" && data?.sessions.some((session) => session.runMode !== "interactive");
  const ready = data !== null && error === null;
  const modeCounts = new Map((data?.availableModes ?? []).map((entry) => [entry.mode, entry.sessions]));
  const totalModeSessions = data === null ? null : data.availableModes.reduce((sum, entry) => sum + entry.sessions, 0);
  const modeCount = (value: AuditModeFilter): number | null => data === null ? null : value === "all" ? totalModeSessions : modeCounts.get(value) ?? 0;

  return <div className="app-shell">
    {menu && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setMenu(false)}/>}
    <aside className={`sidebar ${menu ? "is-open" : ""}`}>
      <div className="brand"><span className="brand-mark"><Icon name="layers" size={26}/></span><div><strong>context overflow<span>.</span></strong><small>EVIDENCE OBSERVATORY</small></div></div>
      <div className="workspace-card"><span className="workspace-avatar">CO</span><div><strong>{data?.source.label ?? "Local workspace"}</strong><small>Session audit trail</small></div><span className="workspace-dot"/></div>
      <span className="nav-label">OBSERVABILITY</span>
      <nav aria-label="Main navigation">{NAV.map((item) => <button key={item.id} className={`nav-item ${view === item.id ? "active" : ""}`} aria-current={view === item.id ? "page" : undefined} onClick={() => navigate(item.id)}><Icon name={item.icon}/><span>{item.label}</span>{item.id === "sessions" && data !== null && <span className="nav-count">{data.metrics.sessions}</span>}{item.id === "health" && (data?.quality.issues.length ?? 0) > 0 && <span className="nav-notice">{data?.quality.issues.length}</span>}</button>)}</nav>
      <footer className="sidebar-footer"><span className="mini-brand">CO</span><div><strong>Context Overflow</strong><small>Audit contract v1</small></div><Icon name="shield" size={16}/></footer>
    </aside>
    <div className="main-shell">
      <header className="topbar"><div className="breadcrumb"><button className="icon-button mobile-menu" onClick={() => setMenu((value) => !value)} aria-label="Toggle navigation" aria-expanded={menu}><Icon name="menu"/></button><Icon name="grid" size={16}/><span>Observability</span><span className="breadcrumb-slash">/</span><strong>{NAV.find((item) => item.id === view)?.label}</strong></div></header>
      <main>
        <section className="page-heading"><div><h1>{title}</h1>{description !== null && <p>{description}</p>}</div><div className="page-actions"><button className="button" onClick={refresh} disabled={revalidating}><Icon name="refresh" size={16} className={revalidating ? "spinning" : ""}/>{revalidating ? "Refreshing" : "Refresh"}</button><button className="button button-primary" disabled={!ready} onClick={() => { if (data !== null) exportMetrics(data); }}><Icon name="download" size={16}/> Export metrics</button></div></section>
        <div className="filter-bar"><div className="dataset-control"><span className={`dataset-dot ${simulated ? "simulated" : ""}`}/><label htmlFor="dataset-mode">Dataset</label><select id="dataset-mode" value={filters.mode} onChange={(event) => { const selected = MODES.find((mode) => mode.value === event.target.value); if (selected !== undefined) { setFilters((prior) => ({ ...prior, mode: selected.value })); closeSelection(); } }}>{MODES.map((mode) => { const count = modeCount(mode.value); return <option key={mode.value} value={mode.value}>{mode.label}{count === null ? "" : count === 0 ? " -- no data" : ` -- ${count} session${count === 1 ? "" : "s"}`}</option>; })}</select></div><div className="date-controls"><label htmlFor="date-from">Session start (UTC)</label><span className="date-time-pair"><input id="date-from" type="date" aria-label="Session start date from" value={filters.from} onChange={(event) => setFilters((prior) => ({ ...prior, from: event.target.value, ...(event.target.value === "" ? { fromTime: "" } : {}) }))}/><input type="time" aria-label="Session start time from UTC" value={filters.fromTime} disabled={filters.from === ""} onChange={(event) => setFilters((prior) => ({ ...prior, fromTime: event.target.value }))}/></span><span>to</span><span className="date-time-pair"><input type="date" aria-label="Session start date through" value={filters.to} onChange={(event) => setFilters((prior) => ({ ...prior, to: event.target.value, ...(event.target.value === "" ? { toTime: "" } : {}) }))}/><input type="time" aria-label="Session start time through UTC" value={filters.toTime} disabled={filters.to === ""} onChange={(event) => setFilters((prior) => ({ ...prior, toTime: event.target.value }))}/></span>{(filters.from !== "" || filters.to !== "") && <button className="icon-button" aria-label="Clear date and time filters" onClick={() => setFilters((prior) => ({ ...prior, from: "", to: "", fromTime: "", toTime: "" }))}><Icon name="close" size={14}/></button>}</div></div>
        {(simulated || mixed) && <div className="demo-banner"><span className="demo-symbol"><Icon name="layers" size={21}/></span><div><strong>{simulated ? "SIMULATED DATA" : "MIXED RECORDING MODES"}<span className="demo-banner-divider"> / </span><span>{simulated ? "A working example, not live usage." : "This view includes non-interactive records."}</span></strong><p>Numbers are derived from session files through the real audit reader. They do not represent measured production savings.</p></div><Badge tone="demo">{simulated ? "Demo dataset" : "Explicit mixed view"}</Badge></div>}
        {error !== null ? <div className="error-box" role="alert"><Icon name="alert" size={23}/><div><h3>Could not read the audit data</h3><p>{error}</p><button className="button" onClick={refresh}>Try again</button></div></div> : data === null ? <Skeleton/> : <>
          {(view === "overview" || view === "sessions") && <MetricCards data={data} inspect={inspect}/>}
          {view === "overview" && <>
            <QualityStrip data={data} go={() => navigate("health")}/>
            <div className="chart-grid"><section className="panel trend-panel"><div className="panel-heading"><div><h2>Context footprint</h2><p>Canonical assessment tokens for accepted contexts, by session start date</p></div><span className="chart-period"><Icon name="clock" size={14}/> UTC</span></div><div className="chart-legend"><span><i className="legend-original"/> Original</span><span><i className="legend-prepared"/> Final</span><strong>{data.metrics.reductionPercent === null ? "No accepted contexts" : `${percent(data.metrics.reductionPercent)} reduction`}</strong></div><TrendChart points={data.trend}/><div className="panel-footnote"><Icon name="file" size={14}/> ContextAssessment v1 estimates. Not provider usage or billing.</div></section><section className="panel decision-panel"><div className="panel-heading"><div><h2>Offer outcomes</h2><p>{number(data.metrics.suggestions)} shown suggestions</p></div><Icon name="activity" size={19}/></div><DecisionMix metrics={data.metrics}/><div className="panel-footnote">Human choices, not automatic tool permissions.</div></section></div>
            <AssessmentOverview data={data}/>
            <EvidenceCoverageOverview data={data}/>
            <ModelSelectionOverview data={data}/>
            <OperationsOverview data={data}/>
            <ReasonsPanel data={data}/>
            <section className="panel"><div className="panel-heading"><div><h2>Recent sessions <span className="heading-count">{data.metrics.sessions}</span></h2><p>The evidence, the choice, and what happened next.</p></div><button className="text-button" onClick={() => { setContribution("all"); navigate("sessions"); }}>View all sessions <Icon name="arrow" size={16}/></button></div><SessionTable sessions={data.sessions.slice(0, 6)} onOpen={openSession}/></section>
            <div className="insight-grid"><section className="panel insight-panel"><div className="insight-icon"><Icon name="shield" size={24}/></div><div><h3>Findings are not permissions.</h3><p><strong>{data.metrics.gates.allow}</strong> allowed, <strong>{data.metrics.gates.caution}</strong> with caution, <strong>{data.metrics.gates.deny}</strong> withheld. These decisions do not count as user acceptances.</p><button className="text-button" onClick={() => { setContribution("all"); navigate("sessions"); }}>Open a session to follow its decisions <Icon name="arrow" size={15}/></button></div></section><section className="panel insight-panel"><div className="insight-icon amber"><Icon name="activity" size={24}/></div><div><h3>{data.quality.issues.length === 0 ? "The recording is readable." : `${data.quality.affectedSessions} recordings need context.`}</h3><p>{data.quality.issues.length === 0 ? "No structural or correlation issues were detected in this population." : `${data.quality.unclosedSessions} unclosed recording(s), ${data.metrics.unknownSubmissions} unknown submission(s). Missing outcomes are never filled in.`}</p><button className="text-button" onClick={() => navigate("health")}>Inspect data health <Icon name="arrow" size={15}/></button></div></section></div>
          </>}
          {view === "sessions" && <section className="panel session-browser"><div className="panel-heading"><div><h2>Recorded sessions <span className="heading-count">{sessions.length}</span></h2><p>All values come from the same correlated audit snapshot.</p></div></div><div className="table-toolbar"><label className="search-field"><Icon name="search" size={17}/><input type="search" placeholder="Search sessions, host, or ID..." value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Search sessions"/></label><select aria-label="Session contribution filter" value={contribution} onChange={(event) => { const value = event.target.value; if (value === "all" || value === "accepted" || value === "offers" || value === "issues") setContribution(value); }}><option value="all">All sessions</option><option value="accepted">Accepted contexts</option><option value="offers">Offers shown</option><option value="issues">Recording notices</option></select><select aria-label="Sort sessions" value={sort} onChange={(event) => { const value = event.target.value; if (value === "recent" || value === "reduction" || value === "acceptances") setSort(value); }}><option value="recent">Most recent</option><option value="reduction">Most tokens reduced</option><option value="acceptances">Most acceptances</option></select></div><SessionTable sessions={sessions} onOpen={openSession}/><div className="table-footer"><span>{sessions.length} of {data.sessions.length} sessions in this population</span><span>Click a session to inspect its audit trail <Icon name="arrow" size={14}/></span></div></section>}
          {view === "health" && <HealthView data={data} open={openSession}/>}
          <footer className="page-footer"><span><Icon name="shield" size={14}/> Powered by your local audit files</span><span>{revalidating ? "Refreshing snapshot..." : `Snapshot: ${date(data.asOf, true)} UTC`} <span className="dot-separator">&middot;</span> {data.metricDefinitionVersion}</span></footer>
        </>}
      </main>
    </div>
    {selection !== null && <SessionDrawer key={selection.id} id={selection.id} asOf={selection.asOf} onClose={closeSelection}/>}
  </div>;
}
