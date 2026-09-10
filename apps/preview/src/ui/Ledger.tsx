import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { LedgerRow, PageRequest, ReceiptSummary, ReviewSection } from "@context-overflow/review";
import { bindingKey } from "./api";
import { display, Empty, Hash, humanize, Metadata, number, Pagination, Range, useInspectionPage } from "./components";
import { TextPanel } from "./TextPanel";
import type { ReceiptSession } from "./useReceipt";

export const sections: { id: ReviewSection; title: string; description: string }[] = [
  { id: "evidence", title: "Evidence", description: "Occurrence identities, source ranges, protection, ranking and output coverage." },
  { id: "transformations", title: "Transformations", description: "Each omission is a separate occurrence. Inspect or restore the exact block—not every block with the same hash." },
  { id: "warnings", title: "Warnings", description: "Read every warning in context. Readiness and integrity are separate from your approval." },
  { id: "mappings", title: "Source mappings", description: "Retained source text and omission markers mapped to absolute ranges in the full prepared payload." },
  { id: "retrieval", title: "Retrieval references", description: "Content-addressed references and occurrence counts. A shared handle does not identify a unique omission." },
  { id: "restorations", title: "Restoration history", description: "Exact occurrence choices carried into this case. Restored blocks are no longer current omissions." },
];

type Occurrence =
  | { kind: "omission"; transformationId: string }
  | { kind: "evidence"; evidenceId: string };
type SourceLocation = Extract<LedgerRow, { source: unknown }>["source"];

function Locations({
  locations, summary, onSource,
}: {
  locations: SourceLocation[];
  summary: ReceiptSummary;
  onSource: (id: string) => void;
}) {
  return <div className="source-locations">
    {locations.slice(0, 3).map((location, index) => <div className="source-location" key={index}>
      <code>{display(location.artifactId)}</code>
      <Range value={location.range} />
      {summary.sources.some((source) => source.id === location.artifactId)
        && <button type="button" className="text-button" onClick={() => onSource(location.artifactId)}
          aria-label={`Inspect source ${display(location.artifactId)}`}>Inspect source ↗</button>}
    </div>)}
    {locations.length > 3 && <p className="quiet">{number(locations.length - 3)} more source ranges in the metadata below.</p>}
  </div>;
}

function Card({
  index, title, tag, identity, children, actions, row,
}: {
  index: number;
  title: string;
  tag: ReactNode;
  identity?: string;
  children: ReactNode;
  actions?: ReactNode;
  row: LedgerRow;
}) {
  return <li className="ledger-card">
    <article>
      <div className="ledger-card-heading">
        <div className="ledger-title"><span className="row-number" aria-label={`Item ${index + 1}`}>{String(index + 1).padStart(2, "0")}</span><h3>{title}</h3></div>
        {tag}
      </div>
      {identity && <code className="row-identity">{display(identity)}</code>}
      {children}
      {actions && <div className="row-actions">{actions}</div>}
      <Metadata value={row} />
    </article>
  </li>;
}

function LedgerCard({
  row, section, index, summary, session, onSelect, onSource,
}: {
  row: LedgerRow;
  section: ReviewSection;
  index: number;
  summary: ReceiptSummary;
  session: ReceiptSession;
  onSelect: (target: Occurrence, trigger: HTMLButtonElement) => void;
  onSource: (id: string) => void;
}) {
  const omissions = (transformationId: string) => <>
    <button type="button" className="button secondary compact"
      onClick={(event) => onSelect({ kind: "omission", transformationId }, event.currentTarget)}
      aria-label={`Inspect omitted text for ${display(transformationId)}`}>Inspect omitted text</button>
    <button type="button" className="button restore compact" disabled={session.busy}
      onClick={() => { void session.change(summary.binding, { kind: "restore", transformationId }); }}
      aria-label={`Restore exact block ${display(transformationId)}`}>Restore exact block</button>
  </>;
  if (section === "evidence" && "coverage" in row && "ranking" in row) {
    return <Card row={row} index={index} title={humanize(row.category)} identity={row.id}
      tag={<div className="badge-group"><span className="badge neutral">Protected</span><span className={`badge ${row.coverage.outputRange === null ? "warning" : "success"}`}>{row.coverage.outputRange === null ? "Stored only" : "Visible in payload"}</span></div>}
      actions={<>
        <button type="button" className="button secondary compact"
          onClick={(event) => onSelect({ kind: "evidence", evidenceId: row.id }, event.currentTarget)}
          aria-label={`Inspect evidence ${display(row.id)}`}>Inspect evidence text</button>
        <button type="button" className="button subtle compact" disabled={session.busy}
          onClick={() => { void session.download(summary.binding, { kind: "evidence", evidenceId: row.id }); }}>Download exact UTF-8</button>
      </>}>
      <Locations locations={[{ artifactId: row.artifactId, range: row.range }]} summary={summary} onSource={onSource} />
      <div className="evidence-facts">
        <div><span className="field-label">Protection</span><p>{display(row.protectionReason)}</p></div>
        <div><span className="field-label">Priority {number(row.ranking.priority)} / 100 · confidence {number(Math.round(row.confidence * 100))}%</span><p>{display(row.ranking.reason)}</p></div>
      </div>
      {row.coverage.outputRange && <Range value={row.coverage.outputRange} label="Full payload coverage" />}
      {row.coverage.outputRange === null && <p className="quiet">Preserved in local storage, but not visibly present in the prepared payload.</p>}
      <Hash label="Exact evidence hash" value={row.hash} />
    </Card>;
  }
  if (section === "transformations" && "operation" in row) {
    return <Card row={row} index={index} title={humanize(row.operation)} identity={row.id}
      tag={<span className="badge warning">Exact omission</span>} actions={omissions(row.id)}>
      <p className="row-description">{display(row.reason)}</p>
      <Locations locations={row.affectedRanges} summary={summary} onSource={onSource} />
      <p className="quiet">Rendered tokens: {number(row.tokenChange.before.count)} → {number(row.tokenChange.after.count)}
        {row.operation === "collapse-repetition" && ` · ${number(row.occurrenceCount)} repeated occurrences`}</p>
      <p className="action-consequence">Restore creates a new validated case and pending review. It invalidates any previous decision.</p>
    </Card>;
  }
  if (section === "warnings" && "severity" in row) {
    return <Card row={row} index={index} title={humanize(row.code)}
      tag={<span className={`badge ${row.severity === "error" ? "danger" : row.severity === "warning" ? "warning" : "neutral"}`}>{display(row.severity)}</span>}>
      <p className="row-description">{display(row.message)}</p>
      {row.sources.length > 0 ? <Locations locations={row.sources} summary={summary} onSource={onSource} />
        : <p className="quiet">Applies to the package; no specific source range was supplied.</p>}
    </Card>;
  }
  if (section === "mappings" && "kind" in row) {
    return <Card row={row} index={index} title={row.kind === "omitted" ? "Omission marker" : "Retained source text"}
      tag={<span className={`badge ${row.kind === "omitted" ? "warning" : "success"}`}>{display(row.kind)}</span>}
      actions={row.kind === "omitted" ? omissions(row.transformationId) : undefined}>
      <Locations locations={[row.source]} summary={summary} onSource={onSource} />
      <Range value={row.outputRange} label="Absolute full-payload output" />
      {row.kind === "omitted" && <Hash label="Exact transformation occurrence" value={row.transformationId} />}
    </Card>;
  }
  if (section === "retrieval" && "sourceOccurrences" in row) {
    const sources = summary.sources.filter((source) => source.handle === row.handle);
    return <Card row={row} index={index} title="Stored content reference"
      identity={row.handle} tag={<span className="badge neutral">{number(row.byteLength)} bytes</span>}
      actions={<>
        <button type="button" className="button secondary compact" disabled={session.busy}
          onClick={() => { void session.download(summary.binding, { kind: "handle", handle: row.handle }); }}>Download exact UTF-8</button>
        {sources.map((source) => <button type="button" className="text-button" key={source.id}
          onClick={() => onSource(source.id)}>Inspect source {display(source.id)} ↗</button>)}
      </>}>
      <p className="row-description">{number(row.sourceOccurrences)} source references · {number(row.evidenceOccurrences)} evidence references</p>
      <Hash label="Stored content hash" value={row.hash} />
      <p className="quiet">For occurrence-specific inspection and restoration, use Evidence, Transformations or Source mappings. A download alone does not restore anything.</p>
    </Card>;
  }
  if (section === "restorations" && "fromCaseHandle" in row) {
    return <Card row={row} index={index} title="Restored exact block" identity={row.transformationId}
      tag={<span className="badge success">Restoration choice</span>}>
      <Locations locations={[row.source]} summary={summary} onSource={onSource} />
      <Hash label="Case where this omission was selected" value={row.fromCaseHandle} />
      <p className="quiet">This occurrence has already been restored. Inspect its source comparison to see the current prepared text.</p>
    </Card>;
  }
  return null;
}

function OccurrenceInspector({
  selected, session, summary, onClose,
}: {
  selected: Occurrence;
  session: ReceiptSession;
  summary: ReceiptSummary;
  onClose: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const key = JSON.stringify(selected);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  }, [key]);
  const id = selected.kind === "omission" ? selected.transformationId : selected.evidenceId;
  return <aside className="occurrence-inspector" aria-label="Selected exact occurrence">
    <div className="inspector-heading">
      <div><span className="eyebrow">Exact occurrence</span><h3 ref={heading} tabIndex={-1}>{selected.kind === "omission" ? "Omitted block inspector" : "Evidence inspector"}</h3></div>
      <button type="button" className="button subtle compact" onClick={onClose}>Close inspection</button>
    </div>
    <code className="row-identity">{display(id)}</code>
    {selected.kind === "omission" && <div className="inspector-restore">
      <p>Restores only this transformation ID, even when other blocks share its content handle. A new pending receipt replaces this one.</p>
      <button type="button" className="button restore" disabled={session.busy}
        onClick={() => { void session.change(summary.binding, { kind: "restore", transformationId: selected.transformationId }); }}>Restore this exact block</button>
    </div>}
    <TextPanel key={key} session={session} summary={summary}
      target={selected.kind === "omission" ? { view: "omission", transformationId: selected.transformationId } : { view: "evidence", evidenceId: selected.evidenceId }}
      downloadTarget={selected}
      title={selected.kind === "omission" ? "Omitted original text" : "Original evidence text"}
      description="Display-escaped content for this occurrence only. Exact UTF-8 is available as an explicit local download." />
  </aside>;
}

export function Ledger({
  summary, session, section, onSection, filter, onFilter, onSource,
}: {
  summary: ReceiptSummary;
  session: ReceiptSession;
  section: ReviewSection;
  onSection: (section: ReviewSection) => void;
  filter: string;
  onFilter: (sourceId: string) => void;
  onSource: (id: string) => void;
}) {
  const sectionId = useId();
  const sourceId = useId();
  const [selected, setSelected] = useState<{ target: Occurrence; context: string; trigger: HTMLButtonElement } | null>(null);
  const identity = `${bindingKey(summary.binding)}:${section}:${filter}`;
  const { readPage } = session;
  const load = useCallback((offset: number, signal: AbortSignal) => {
    const request: PageRequest = { section, offset, limit: 25, ...(filter === "" ? {} : { sourceId: filter }) };
    return readPage(summary.binding, request, signal);
  }, [filter, readPage, section, summary.binding]);
  const pagination = useInspectionPage(identity, load);
  const context = `${identity}:${pagination.offset}`;
  const activeSelection = selected?.context === context ? selected : null;
  const page = pagination.page;
  const info = sections.find((item) => item.id === section);
  useLayoutEffect(() => { setSelected(null); }, [context]);
  return <>
    <div className="ledger-controls">
      <div className="select-field">
        <label htmlFor={sectionId}>Ledger section</label>
        <select id={sectionId} value={section} onChange={(event) => onSection(event.target.value as ReviewSection)}>
          {sections.map((item) => <option key={item.id} value={item.id}>{item.title} · {number(summary.counts[item.id])}</option>)}
        </select>
      </div>
      <div className="select-field">
        <label htmlFor={sourceId}>Filter by source</label>
        <select id={sourceId} value={filter} onChange={(event) => onFilter(event.target.value)}>
          <option value="">All sources · includes package-wide records</option>
          {summary.sources.map((source) => <option key={source.id} value={source.id}>{display(source.name)} · {display(source.id)}</option>)}
        </select>
      </div>
      <span className="badge neutral">25 records / page</span>
    </div>
    <p className="ledger-description">{info?.description}</p>
    {filter !== "" && <p className="filter-note">Source filter active. Switch to “All sources” to include package-wide warnings and records without source references.</p>}
    {activeSelection && <OccurrenceInspector
      selected={activeSelection.target} session={session} summary={summary}
      onClose={() => {
        setSelected(null);
        if (activeSelection.trigger.isConnected) activeSelection.trigger.focus();
      }}
    />}
    <div aria-busy={pagination.loading}>
      {page ? page.items.length === 0 ? <Empty title={`No ${info?.title.toLowerCase() ?? "records"} in this view`}>
        {filter === "" ? "The current validated receipt has no records in this section." : "No records match this source. Clear the source filter to inspect the whole package."}
      </Empty> : <ol className="ledger-list" aria-label={`${info?.title ?? "Receipt"} records`} start={page.offset + 1}>
        {page.items.map((row, index) => <LedgerCard key={`${context}:${index}`} row={row} index={page.offset + index}
          section={section} summary={summary} session={session} onSource={onSource}
          onSelect={(target, trigger) => setSelected({ target, trigger, context })} />)}
      </ol> : <div className="ledger-loading" role="status"><span className="loading-dot" aria-hidden="true" /> Loading a bounded ledger page…</div>}
    </div>
    <Pagination
      label={info?.title ?? "Ledger"}
      offset={page && page.total > 0 ? page.offset + 1 : 0}
      end={page ? page.offset + page.items.length : 0}
      total={page?.total ?? null}
      nextOffset={page?.nextOffset ?? null}
      {...{ loading: pagination.loading, canPrevious: pagination.canPrevious, previous: pagination.previous, next: pagination.next, first: pagination.first }}
    />
  </>;
}
