import { useId, useLayoutEffect, useRef, useState } from "react";
import type {
  LegacyReceiptSummary,
  PipelineReceiptSummary,
  PipelineReceiptSummaryV2,
  ReceiptSummary,
  ReviewSection,
} from "@context-overflow/review";
import { bindingKey } from "./api";
import { display, Hash, humanize, Metadata, number, SectionHeading } from "./components";
import { Ledger } from "./Ledger";
import { SourceWorkspace } from "./TextPanel";
import type { SourceView } from "./TextPanel";
import { useReceipt } from "./useReceipt";
import type { ReceiptSession } from "./useReceipt";

function suggestedSourceId(fileName: string, summary: ReceiptSummary): string {
  const stem = fileName.replace(/\.[^.]*$/, "");
  const base = stem.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 96) || "evidence";
  const used = new Set(summary.sources.map((source) => source.id));
  if (!used.has(base)) return base;
  for (let suffix = 2; suffix < 1_000; suffix += 1) {
    const candidate = `${base.slice(0, 123 - String(suffix).length)}-${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  return `evidence-${Date.now()}`;
}

function EvidenceUploadPanel({ summary, session }: { summary: ReceiptSummary; session: ReceiptSession }) {
  const fileId = useId();
  const sourceId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [id, setId] = useState("");
  const [validation, setValidation] = useState("");
  if (!session.evidenceUploadEnabled) return null;
  const add = async () => {
    if (file === null) {
      setValidation("Choose a local UTF-8 text file first.");
      return;
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) || summary.sources.some((source) => source.id === id)) {
      setValidation("Use a distinct 1-128 character source ID containing only letters, digits, dots, underscores, or hyphens.");
      return;
    }
    if (file.size < 1 || file.size > 1024 * 1024) {
      setValidation("Choose a nonempty file no larger than 1 MiB.");
      return;
    }
    setValidation("");
    if (await session.addEvidence(summary.binding, file, id)) {
      setFile(null);
      setId("");
      const input = document.getElementById(fileId);
      if (input instanceof HTMLInputElement) input.value = "";
    }
  };
  return <section className="evidence-upload" aria-labelledby="evidence-upload-title">
    <div className="card-title-row">
      <div><span className="eyebrow">Human-selected evidence</span><h3 id="evidence-upload-title">Add the missing evidence without exposing a path to the agent</h3></div>
      <span className="badge neutral">UTF-8 · 1 MiB max</span>
    </div>
    <p>The browser sends only the file bytes you select to this loopback review server. A fresh case is prepared, any prior approval is invalidated, and manual omission restorations must be reviewed again.</p>
    <div className="evidence-upload-fields">
      <label htmlFor={fileId}><span>Local evidence file</span><input id={fileId} type="file"
        disabled={session.busy}
        onChange={(event) => {
          const selected = event.target.files?.[0] ?? null;
          setFile(selected);
          setValidation("");
          if (selected !== null) setId(suggestedSourceId(selected.name, summary));
        }} /></label>
      <label htmlFor={sourceId}><span>Source ID recorded in the receipt</span><input id={sourceId} type="text"
        value={id} maxLength={128} disabled={session.busy || file === null}
        placeholder="missing-evidence"
        onChange={(event) => { setId(event.target.value); setValidation(""); }} /></label>
      <button type="button" className="button restore" disabled={session.busy || file === null}
        onClick={() => { void add(); }}>Add evidence and prepare again</button>
    </div>
    {file && <p className="evidence-file">Selected: <strong>{display(file.name)}</strong> · {number(file.size)} bytes. No filesystem path is available to this page.</p>}
    {validation && <p className="evidence-validation" role="alert">{validation}</p>}
    {session.evidenceDelta && <div className="evidence-delta" role="status">
      <strong>Evidence Coverage: {number(session.evidenceDelta.before)}% → {number(session.evidenceDelta.after)}%
        {" "}({session.evidenceDelta.delta >= 0 ? "+" : ""}{number(session.evidenceDelta.delta)})</strong>
      {session.evidenceDelta.resolved.length > 0 && <span>Improved: {session.evidenceDelta.resolved.map(humanize).join(", ")}.</span>}
      {session.evidenceDelta.suppliedReferences.length > 0 && <span>Now supplied: {session.evidenceDelta.suppliedReferences.map(display).join(", ")}.</span>}
      {session.evidenceDelta.regressed.length > 0 && <span>Regressed: {session.evidenceDelta.regressed.map(humanize).join(", ")}.</span>}
    </div>}
  </section>;
}

function SufficiencyPanel({ summary, session }: { summary: LegacyReceiptSummary; session: ReceiptSession }) {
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
    <EvidenceUploadPanel summary={summary} session={session} />
    <details className="token-limitations">
      <summary>How this score is computed</summary>
      <ul>{reasons.map((reason, index) => <li key={index}>{display(reason)}</li>)}</ul>
      <p>{summary.gate.uncertainty}</p>
      <Metadata value={summary.gate.inputs} label="Deterministic gate inputs" />
    </details>
  </section>;
}

function EvidenceCoveragePanel({
  summary,
  session,
}: {
  summary: PipelineReceiptSummaryV2;
  session: ReceiptSession;
}) {
  const coverage = summary.evidenceCoverage;
  const tone = coverage.verdict === "sufficient" ? "success"
    : coverage.verdict === "partial" ? "warning" : "danger";
  return <section className={`sufficiency-card is-${coverage.verdict}`} aria-labelledby="coverage-title">
    <div className="card-title-row">
      <div><span className="eyebrow">Authoritative gate</span><h3 id="coverage-title">Evidence Coverage v2</h3></div>
      <span className={`badge ${tone}`}>{summary.gate.decision === "proceed" ? "Proceed" : "Gather more evidence"}</span>
    </div>
    <div className="sufficiency-gauge">
      <strong className="sufficiency-percent">
        {coverage.coverage === null ? "Not scored" : `${number(coverage.coverage)}%`}
      </strong>
      <div className="sufficiency-track" role="img"
        aria-label={coverage.coverage === null
          ? `Evidence Coverage invalid, ${coverage.verdict}`
          : `Evidence Coverage ${coverage.coverage} percent, ${coverage.verdict}`}>
        <span className={`sufficiency-fill is-${coverage.verdict}`} style={{ width: `${coverage.coverage ?? 0}%` }} />
      </div>
    </div>
    <p>Verdict: <strong>{humanize(coverage.verdict)}</strong>. Enforcement: {humanize(summary.gate.enforcement)}.</p>
    <ul className="sufficiency-requirements">
      {coverage.parameters.map((parameter) => <li key={parameter.id} className={`is-${parameter.status}`}>
        <span className="requirement-mark" aria-hidden="true">
          {parameter.status === "satisfied" ? "✓" : parameter.status === "partial" ? "~" : "✕"}
        </span>
        <span className="requirement-label">{display(parameter.label)}</span>
        <span className="requirement-weight">
          {number(parameter.baseWeight)} base · {number(parameter.normalizedWeight)} normalized · {number(parameter.earnedPoints)} earned
        </span>
        <span className="requirement-finding">{display(parameter.finding)}</span>
        {parameter.nextAction && <span className="requirement-action">{display(parameter.nextAction)}</span>}
      </li>)}
    </ul>
    <EvidenceUploadPanel summary={summary} session={session} />
    <details className="token-limitations">
      <summary>Gate reasons and delivery identity</summary>
      <ul>{summary.gate.reasons.map((reason, index) => <li key={index}>{display(reason)}</li>)}</ul>
      <Metadata value={summary.pipeline.delivery} label="Bound delivery projection" />
    </details>
  </section>;
}

type PipelineSummary = PipelineReceiptSummary;
type PipelineFinding = PipelineSummary["cq"]["findings"][number];
type PipelineEvaluation = PipelineSummary["cq"]["evaluations"][number];

function evaluationTone(outcome: string): "success" | "warning" | "danger" | "neutral" {
  if (outcome === "detected") return "warning";
  if (outcome === "insufficient-evidence" || outcome === "error") return "danger";
  if (outcome === "not-detected") return "success";
  return "neutral";
}

function findingDescription(finding: PipelineFinding): string {
  const details = [
    finding.requirementId === null ? `Fact: ${finding.factKind}` : `Requirement: ${finding.requirementId}`,
    finding.failure === null ? null : `Failure: ${finding.failure.failureId} (${finding.failure.sourceId})`,
    finding.evidenceCoverage === null ? null : `Coverage: ${finding.evidenceCoverage}`,
    finding.citations.length === 0 ? null : `${number(finding.citations.length)} citation${finding.citations.length === 1 ? "" : "s"}`,
    finding.suggestedNextEvidence.length === 0 ? null : `Next: ${finding.suggestedNextEvidence.map(display).join("; ")}`,
  ].filter((detail): detail is string => detail !== null);
  return details.join(" · ");
}

function EvaluationRow({ evaluation, additional = false }: { evaluation: PipelineEvaluation; additional?: boolean }) {
  return <div className="warning-count">
    <span>{additional ? "Additional conflict" : "Canonical CQ"} · {display(evaluation.detectorId)}</span>
    <strong className={`badge ${evaluationTone(evaluation.outcome)}`}>{display(evaluation.outcome)}</strong>
    <small>{display(evaluation.category)}</small>
  </div>;
}

function FindingRow({ finding }: { finding: PipelineFinding }) {
  const additional = finding.detectorId === "legacy-conflict";
  return <div className="warning-count">
    <span>{additional ? "Additional conflict" : humanize(finding.category)} · {display(finding.detectorId)}</span>
    <strong>{display(finding.findingId)}</strong>
    <small>{findingDescription(finding)}</small>
  </div>;
}

function PipelineOverview({ summary }: { summary: PipelineReceiptSummaryV2 }) {
  const pipeline = summary.pipeline;
  const canonical = pipeline.cq.evaluations.filter(({ detectorId }) => detectorId !== "legacy-conflict");
  const additional = pipeline.cq.evaluations.filter(({ detectorId }) => detectorId === "legacy-conflict");
  const gaps = pipeline.cq.findings.filter(({ category }) => category === "gap");
  const conflicts = pipeline.cq.findings.filter(({ category, detectorId }) =>
    category === "conflict" && detectorId !== "legacy-conflict");
  const legacyConflicts = pipeline.cq.findings.filter(({ detectorId }) => detectorId === "legacy-conflict");
  return <section className="warning-card" aria-labelledby="pipeline-title">
    <div className="card-title-row">
      <h3 id="pipeline-title">Pipeline assessment</h3>
      <span className="badge neutral">{display(pipeline.classification.classifierVersion)}</span>
    </div>
    <div className="warning-counts">
      <div className="warning-count">
        <span>Binary classification</span>
        <strong>{display(pipeline.classification.label)}</strong>
        <small>Routing: {display(pipeline.classification.routing)} · confidence {number(Math.round(pipeline.classification.confidence * 100))}%{pipeline.classification.ambiguous ? " · ambiguous" : ""}</small>
      </div>
      <div className="warning-count">
        <span>Assessment / projection</span>
        <strong>{display(pipeline.projection.kind)}</strong>
        <small>Assessment {display(pipeline.assessment.digest)} · projection {display(pipeline.projection.textHash)}</small>
      </div>
    </div>
    <p>{display(pipeline.classification.reason)}</p>
    <p><span className="badge neutral">Rohit pipeline facts</span>{" "}
      Protect and verify remain upstream placeholders; validated preparation integrity and the Evidence Coverage sidecar authorize delivery.</p>
    <h4>Canonical CQ evaluations</h4>
    <div className="warning-counts">
      {canonical.map((evaluation) => <EvaluationRow key={evaluation.detectorId} evaluation={evaluation} />)}
    </div>
    <h4>Additional non-CQ conflict evaluation</h4>
    <div className="warning-counts">
      {additional.length === 0 ? <p>No additional legacy-conflict evaluation was recorded.</p>
        : additional.map((evaluation) => <EvaluationRow key={evaluation.detectorId} evaluation={evaluation} additional />)}
    </div>
    <h4>Gap findings</h4>
    <div className="warning-counts">
      {gaps.length === 0 ? <p>No Gap findings were recorded.</p> : gaps.map((finding) => <FindingRow key={finding.findingId} finding={finding} />)}
    </div>
    <h4>Conflict findings</h4>
    <div className="warning-counts">
      {conflicts.length === 0 && legacyConflicts.length === 0 ? <p>No Conflict findings were recorded.</p> : <>
        {conflicts.map((finding) => <FindingRow key={finding.findingId} finding={finding} />)}
        {legacyConflicts.map((finding) => <FindingRow key={finding.findingId} finding={finding} />)}
      </>}
    </div>
  </section>;
}

function ReceiptOverview({ summary, session, onWarnings }: { summary: ReceiptSummary; session: ReceiptSession; onWarnings: () => void }) {
  const tokenizer = summary.tokenChange.after.tokenizer;
  const delta = summary.tokenChange.delta;
  const canProceed = summary.schemaVersion === 2
    ? summary.gate.decision === "proceed"
    : summary.readiness.status === "ready";
  const readinessReasons = summary.readiness.status === "ready"
    ? []
    : summary.readiness.reasons;
  return <>
    {summary.schemaVersion === 2
      ? <EvidenceCoveragePanel summary={summary} session={session} />
      : <SufficiencyPanel summary={summary} session={session} />}
    <section className="warning-card" aria-labelledby="signals-title">
      <div className="card-title-row"><h3 id="signals-title">Developer signals</h3><span className="badge neutral">Deterministic</span></div>
      <div className="warning-counts">
        {summary.signals.signals.map((signal) => <div className="warning-count" key={signal.id}>
          <span>{signal.id} · {display(signal.label)}</span><strong>{display(signal.status)}</strong>
          <small>{display(signal.finding)}</small>
        </div>)}
      </div>
    </section>
    {summary.schemaVersion === 2 && <PipelineOverview summary={summary} />}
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
      <section className={`readiness-card ${canProceed ? "is-ready" : "is-blocked"}`} aria-labelledby="readiness-title">
        <div className="card-title-row"><h3 id="readiness-title">Integrity & readiness</h3><span className={`badge ${canProceed ? "success" : "danger"}`}>{humanize(summary.readiness.status)}</span></div>
        <p>The local server validated this receipt’s identity and preparation. {summary.schemaVersion === 2
          ? "Evidence Coverage is the approval authority; Rohit's readiness facts remain supporting detail."
          : "Readiness is a separate gate—not your approval."}</p>
        {canProceed
          ? <p className="readiness-conclusion">Eligible for an explicit human decision. Warnings may still need your attention.</p>
          : <><strong className="readiness-conclusion">Approval is blocked. Recorded reasons:</strong><ul className="readiness-reasons">
            {readinessReasons.map((reason, index) => <li key={index}>{display(reason)}</li>)}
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
  const coverageBlocked = summary.schemaVersion === 2
    && summary.gate.decision !== "proceed";
  const disabled = session.busy || summary.status !== "pending" || coverageBlocked
    || (summary.schemaVersion === 1 && summary.readiness.status !== "ready");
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
      <ReceiptOverview summary={summary} session={session} onWarnings={() => {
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
      <span className="local-indicator"><span aria-hidden="true" /> Local review</span>
    </header>
    <main id="main-content">
      <section className="hero" aria-labelledby="page-title">
        <div><span className="eyebrow">Know before you trust.</span><h1 id="page-title">Is the answer<br /><span>even in here?</span></h1>
          <p className="hero-description">One number, before the agent answers.<br className="wide-only" /> See what is present, what is cited, and what the failure names but you never supplied.</p></div>
        <div className="hero-receipt" aria-hidden="true"><span>LOCAL CONTEXT RECEIPT</span><div className="receipt-art-line" /><div className="receipt-art-line short" /><div className="receipt-art-rule" /><div className="receipt-art-line" /><strong>you decide<span>✓</span></strong><small>REVIEW SENDS NOTHING</small></div>
      </section>
      <aside className="privacy-note" aria-label="Local review privacy boundary">
        <span className="privacy-icon" aria-hidden="true">⌂</span>
        <div><strong>Preparation, inspection, evidence addition and approval stay local.</strong><p>This page talks only to its same-origin <code>127.0.0.1</code> server and makes no model, analytics, telemetry, font or remote-service requests. Approval records a local decision and sends nothing. Only a later explicit <code>context_handoff</code> sends the frozen approved payload to the owner-configured Copilot runtime.</p></div>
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
    <footer className="site-footer"><span>Context Overflow <span aria-hidden="true">/</span> local review surface</span><span>Bounded inspection. Exact retrieval. No automatic handoff.</span></footer>
  </div>;
}
