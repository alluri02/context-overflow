import type { ReactNode } from "react";
import type { AuditMetrics, AuditReason, AuditSessionSummary, AuditTrendPoint, ContextSignalId } from "@context-overflow/observability/dashboard";

export type IconName = "grid" | "sessions" | "activity" | "shield" | "arrow" | "refresh" | "download" | "chevron" | "close" | "menu" | "search" | "check" | "alert" | "file" | "send" | "clock" | "layers";
const ICONS: Record<IconName, ReactNode> = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
  sessions: <><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M8 13h3m-3 3h8"/></>,
  activity: <path d="M3 12h4l3-8 4 16 3-8h4"/>,
  shield: <><path d="m12 3 8 3v5c0 5-5 8-8 10-3-2-8-5-8-10V6l8-3Z"/><path d="m8 12 3 3 5-6"/></>,
  arrow: <path d="M5 12h14m-6-6 6 6-6 6"/>,
  refresh: <><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1"/></>,
  download: <><path d="M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5"/></>,
  chevron: <path d="m9 5 7 7-7 7"/>,
  close: <path d="m6 6 12 12M6 18 18 6"/>,
  menu: <path d="M4 6h16M4 12h16M4 18h16"/>,
  search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
  check: <path d="m5 12 4 4L19 6"/>,
  alert: <><path d="m12 3 10 17H2L12 3Z"/><path d="M12 9v4m0 3v.5"/></>,
  file: <><path d="M14 3H5v18h14V8l-5-5Z"/><path d="M14 3v5h5M8 12h8m-8 4h6"/></>,
  send: <><path d="m3 10 18-7-7 18-3-8-8-3Z"/><path d="m11 13 10-10"/></>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  layers: <><path d="m12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5"/></>,
};

export function Icon({ name, size = 20, className = "" }: { name: IconName; size?: number; className?: string }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>{ICONS[name]}</svg>;
}

export const number = (value: number): string => new Intl.NumberFormat("en-US").format(value);
export const compact = (value: number): string => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value).replace("K", "k");
export const percent = (value: number | null): string => value === null ? "--" : `${value.toFixed(1)}%`;
export const footprintChange = (value: number | null, qualifier = ""): string =>
  value === null ? "--" : `${percent(Math.abs(value))} ${qualifier}${value < 0 ? "expansion" : "reduction"}`;
export const humanize = (value: string): string => value.replace(/[-_]/g, " ");
export const milliseconds = (value: number | null): string =>
  value === null ? "--" : value < 1_000 ? `${Math.round(value)} ms` : `${(value / 1_000).toFixed(value < 10_000 ? 2 : 1)} s`;
export const shortId = (value: string): string => value.slice(0, 8);
export const shortDigest = (value: string): string => value.startsWith("sha256:") ? value.slice(7, 15) : value.slice(0, 8);
export function date(value: string, time = false): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...(time ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}) }).format(new Date(value));
}
export const SIGNALS: Record<ContextSignalId, string> = {
  "CQ-01": "Source-aware paste/source match",
  "CQ-02": "Distinct diagnostic failures",
  "CQ-03": "Evidence completeness",
  "CQ-04": "Safe repetition reduction",
  "CQ-05": "Task-focused scoped reduction",
  "CQ-06": "Specific missing facts",
  "CQ-07": "Freshness snapshot",
};

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: string }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function EmptyState({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="empty-state"><span className="empty-icon"><Icon name="layers" size={28}/></span><h3>{title}</h3><p>{children}</p>{action}</div>;
}

export function Skeleton() {
  return <div className="loading-layout" aria-label="Loading audit data" role="status"><div className="skeleton skeleton-banner"/><div className="metric-grid">{[0, 1, 2, 3].map((item) => <div className="skeleton skeleton-metric" key={item}/>)}</div><div className="skeleton skeleton-chart"/><span className="sr-only">Reading local session files...</span></div>;
}

export function TrendChart({ points }: { points: AuditTrendPoint[] }) {
  if (points.length === 0 || points.every((point) => point.originalTokens === 0 && point.finalTokens === 0)) {
    return <EmptyState title="No accepted context comparisons">Accepted preparations will populate this chart. Nothing is inferred from missing data.</EmptyState>;
  }
  const width = Math.max(630, points.length * 70);
  const left = 52;
  const plotHeight = 176;
  const top = 17;
  const step = (width - left - 20) / points.length;
  const maximum = Math.max(1, ...points.flatMap((point) => [point.originalTokens, point.finalTokens]));
  return <div className="chart-scroll"><svg viewBox={`0 0 ${width} 238`} style={{ minWidth: width }} className="trend-chart" role="img" aria-label="Original and prepared estimated tokens by session start date">
    <defs><linearGradient id="prepared-gradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#8173ff"/><stop offset="100%" stopColor="#635bdf"/></linearGradient></defs>
    {[0, 1, 2, 3, 4].map((tick) => {
      const y = top + plotHeight - tick * plotHeight / 4;
      return <g key={tick}><line x1={left} y1={y} x2={width - 15} y2={y} stroke="#e9ecf3" strokeDasharray={tick === 0 ? undefined : "3 4"}/><text x={left - 12} y={y + 4} textAnchor="end" className="chart-label">{compact(maximum * tick / 4)}</text></g>;
    })}
    {points.map((point, index) => {
      const x = left + step * index + step / 2;
      const bar = Math.min(21, step * 0.27);
      const original = point.originalTokens / maximum * plotHeight;
      const prepared = point.finalTokens / maximum * plotHeight;
      return <g key={point.date}>
        <title>{`${point.date}: ${number(point.originalTokens)} original, ${number(point.finalTokens)} final (${number(point.reducedTokens)} reduced); ${number(point.sessions)} session${point.sessions === 1 ? "" : "s"}, ${number(point.suggestions)} shown, ${number(point.acceptances)} acceptances`}</title>
        <rect x={x - bar - 3} y={top + plotHeight - original} width={bar} height={original} rx="4" fill="#e3e0fc"/>
        <rect x={x + 3} y={top + plotHeight - prepared} width={bar} height={prepared} rx="4" fill="url(#prepared-gradient)"/>
        <text x={x} y={224} textAnchor="middle" className="chart-label">{date(`${point.date}T00:00:00Z`)}</text>
      </g>;
    })}
  </svg></div>;
}

export const DECISION_COLORS = { accepted: "#21a993", rejected: "#db727f", cancelled: "#efb765", invalidated: "#9a8ddd", pending: "#c5cbd7" };
export function DecisionMix({ metrics }: { metrics: AuditMetrics }) {
  const segments = [
    { label: "Accepted", count: metrics.acceptances, color: DECISION_COLORS.accepted },
    { label: "Rejected", count: metrics.rejected, color: DECISION_COLORS.rejected },
    { label: "Cancelled", count: metrics.cancelled, color: DECISION_COLORS.cancelled },
    { label: "Invalidated", count: metrics.invalidated, color: DECISION_COLORS.invalidated },
    { label: "Pending", count: metrics.pending, color: DECISION_COLORS.pending },
  ];
  let position = 0;
  const gradient = segments.map((segment) => {
    const start = position;
    position += metrics.suggestions === 0 ? 0 : segment.count / metrics.suggestions * 100;
    return `${segment.color} ${start}% ${position}%`;
  }).join(", ");
  return <div className="decision-mix">
    <div className="donut" style={{ background: metrics.suggestions === 0 ? "#eef0f6" : `conic-gradient(${gradient})` }} role="img" aria-label={`${percent(metrics.acceptanceRate)} acceptance across ${metrics.suggestions} shown offers`}>
      <div className="donut-center"><strong>{percent(metrics.acceptanceRate)}</strong><span>acceptance rate</span></div>
    </div>
    <div className="decision-legend">{segments.map((segment) => <div key={segment.label}><span className="legend-label"><i style={{ background: segment.color }}/>{segment.label}</span><strong>{number(segment.count)}</strong></div>)}</div>
  </div>;
}

export function SessionTable({ sessions, onOpen }: { sessions: AuditSessionSummary[]; onOpen: (id: string) => void }) {
  if (sessions.length === 0) return <EmptyState title="No matching sessions">Try a different dataset, date range, or search. Real data never falls back to demo recordings.</EmptyState>;
  return <div className="table-scroll"><table className="session-table"><thead><tr><th>Session</th><th>Assessment</th><th>Evidence Coverage</th><th>Model advice</th><th>Accepted / shown</th><th>Token change</th><th>Status</th><th>Started (UTC)</th><th><span className="sr-only">Open</span></th></tr></thead><tbody>
    {sessions.map((session) => <tr key={session.id}>
      <td><button className="session-link" onClick={() => onOpen(session.id)}><span className="session-symbol"><Icon name="file" size={19}/></span><span><strong>{session.title}</strong><span className="session-caption"><span className="mono">{shortId(session.id)}</span><span>{session.host === "agency-copilot" ? "Agency Copilot" : humanize(session.host)}</span></span></span></button></td>
      <td>{session.latestAssessment === null ? <span className="muted">--</span> : <div className="evidence-mini"><Badge tone="neutral">{humanize(session.latestAssessment.classification)}</Badge><span className="cell-caption">{Math.round(session.latestAssessment.intentConfidence * 100)}% confidence</span></div>}</td>
      <td>{session.latestEvidenceCoverage === null ? <span className="muted">--</span> : <div className="evidence-mini"><Badge tone={session.latestEvidenceCoverage.verdict === "sufficient" ? "positive" : session.latestEvidenceCoverage.verdict === "partial" ? "warning" : "negative"}>{session.latestEvidenceCoverage.coverage === null ? "unscored" : `${session.latestEvidenceCoverage.coverage}%`}</Badge><span className="cell-caption">{session.latestEvidenceCoverage.verdict}{session.latestEvidenceCoverage.failedGates > 0 ? ` / ${session.latestEvidenceCoverage.failedGates} failed gate${session.latestEvidenceCoverage.failedGates === 1 ? "" : "s"}` : ""}</span></div>}</td>
      <td>{session.latestModelSelection === null ? <span className="muted">--</span> : <div className="advice-mini"><Badge tone={session.latestModelSelection.action === "recommend-model" ? "demo" : "neutral"}>{session.latestModelSelection.action === "recommend-model" ? "Recommend" : session.latestModelSelection.action === "gather-evidence" ? "Gather evidence" : "Keep current"}</Badge><span className="cell-caption">{humanize(session.latestModelSelection.decision)}</span></div>}</td>
      <td><strong>{session.metrics.acceptances}</strong><span className="muted"> / {session.metrics.suggestions}</span></td>
      <td><strong className="positive-text">{compact(session.metrics.reducedTokens)}</strong><span className="cell-caption">estimated reduction</span></td>
      <td><Badge tone={session.status === "ended" ? "positive" : session.status === "invalid" ? "negative" : "warning"}>{session.status === "ended" ? "Closed" : humanize(session.status)}</Badge></td>
      <td className="date-cell">{date(session.startedAt, true)}</td>
      <td><button className="icon-button" aria-label={`Open session ${shortId(session.id)}`} onClick={() => onOpen(session.id)}><Icon name="chevron" size={17}/></button></td>
    </tr>)}
  </tbody></table></div>;
}

export function ReasonList({ reasons }: { reasons: AuditReason[] }) {
  const sorted = [...reasons].sort((a, b) => b.count - a.count);
  const total = sorted.reduce((sum, reason) => sum + reason.count, 0);
  return <div className="reason-list">{sorted.map((reason) => {
    const share = total === 0 ? 0 : reason.count / total * 100;
    return <div className="reason-row" key={reason.code}><span className="reason-name">{humanize(reason.code)}</span><span className="reason-track"><i style={{ width: `${share}%` }}/></span><strong>{number(reason.count)}</strong></div>;
  })}</div>;
}

export function SignalBadge({ hit, outcome }: { hit: boolean; outcome: string }) {
  return <Badge tone={hit ? "demo" : outcome === "error" || outcome === "insufficient-evidence" ? "warning" : "neutral"}>
    {hit && <Icon name="check" size={12}/>} {humanize(outcome)}
  </Badge>;
}
