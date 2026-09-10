import { useCallback, useId, useState } from "react";
import type { ReceiptSummary, ReviewRetrievalTarget, TextRequest } from "@context-overflow/review";
import { bindingKey } from "./api";
import { display, Empty, Hash, Metadata, number, Pagination, Range, useInspectionPage } from "./components";
import type { ReceiptSession } from "./useReceipt";

export type TextTarget =
  | { view: "original"; sourceId: string }
  | { view: "prepared"; sourceId?: string }
  | { view: "omission"; transformationId: string }
  | { view: "evidence"; evidenceId: string };

export function TextPanel({
  session, summary, target, title, description, downloadTarget,
}: {
  session: ReceiptSession;
  summary: ReceiptSummary;
  target: TextTarget;
  title: string;
  description: string;
  downloadTarget?: ReviewRetrievalTarget;
}) {
  const titleId = useId();
  const { readText } = session;
  const targetKey = JSON.stringify(target);
  const identity = `${bindingKey(summary.binding)}:${targetKey}`;
  const load = useCallback((offset: number, signal: AbortSignal) => {
    const selected = JSON.parse(targetKey) as TextTarget;
    const request: TextRequest = { ...selected, offset, limit: 8_192 };
    return readText(summary.binding, request, signal);
  }, [readText, summary.binding, targetKey]);
  const pagination = useInspectionPage(identity, load);
  const page = pagination.page;

  return <section className="text-panel" aria-labelledby={titleId} aria-busy={pagination.loading}>
    <div className="text-panel-heading">
      <div><h3 id={titleId}>{title}</h3><p>{description}</p></div>
      <span className="badge neutral">Inert text</span>
    </div>
    {page ? <>
      <div className="text-range"><Range value={page.range} label="Displayed range" />
        <span>{number(page.totalUtf16)} UTF-16 units · {number(page.totalUtf8)} UTF-8 bytes in this entire view</span>
      </div>
      {page.totalUtf16 === 0 ? <Empty title="This view is empty">The server returned a valid, zero-length text view.</Empty>
        : <pre className="source-text" tabIndex={0} aria-label={`${title}, display-escaped text`}>{display(page.text)}</pre>}
      <Hash label="SHA-256 of the entire unescaped view, not just this page" value={page.hash} />
    </> : <div className="text-loading" role="status"><span className="loading-dot" aria-hidden="true" /> Loading up to 8,192 UTF-16 units…</div>}
    <Pagination
      label={title}
      offset={page?.range.utf16.start ?? pagination.offset}
      end={page?.range.utf16.end ?? pagination.offset}
      total={page?.totalUtf16 ?? null}
      nextOffset={page?.nextOffset ?? null}
      {...{ loading: pagination.loading, canPrevious: pagination.canPrevious, previous: pagination.previous, next: pagination.next, first: pagination.first }}
    />
    <div className="text-panel-footer">
      <p>Offsets are zero-based and end-exclusive, before display escapes. Next uses the server’s Unicode-safe boundary.</p>
      {downloadTarget && <button type="button" className="button secondary compact" disabled={session.busy}
        onClick={() => { void session.download(summary.binding, downloadTarget); }}>Download exact UTF-8</button>}
    </div>
  </section>;
}

export interface SourceView {
  mode: "source" | "payload";
  sourceId: string;
  opened: boolean;
}

export function SourceWorkspace({
  session, summary, view, onChange,
}: {
  session: ReceiptSession;
  summary: ReceiptSummary;
  view: SourceView;
  onChange: (view: SourceView) => void;
}) {
  const sourceLabel = useId();
  const source = summary.sources.find((item) => item.id === view.sourceId);
  const [showSourceDetails, setShowSourceDetails] = useState(false);
  return <>
    <div className="workspace-controls">
      <div className="segmented" aria-label="Text inspection mode">
        <button type="button" aria-pressed={view.mode === "source"}
          onClick={() => onChange({ ...view, mode: "source", opened: false })}>Source comparison</button>
        <button type="button" aria-pressed={view.mode === "payload"}
          onClick={() => onChange({ ...view, mode: "payload", opened: false })}>Full prepared payload</button>
      </div>
      <span className="quiet">8,192 units / page · loaded on demand</span>
    </div>
    {view.mode === "source" ? <>
      <div className="source-picker">
        <div className="select-field">
          <label htmlFor={sourceLabel}>Source from this receipt</label>
          <select id={sourceLabel} value={source?.id ?? ""} disabled={summary.sources.length === 0}
            onChange={(event) => onChange({ mode: "source", sourceId: event.target.value, opened: false })}>
            {summary.sources.length === 0 && <option value="">No sources</option>}
            {summary.sources.map((item) => <option key={item.id} value={item.id}>{display(item.name)} · {display(item.id)}</option>)}
          </select>
        </div>
        <button type="button" className="button secondary" disabled={!source || view.opened}
          onClick={() => onChange({ ...view, opened: true })}>Inspect source</button>
      </div>
      {source && <div className="source-facts">
        <span className="badge neutral">{display(source.type)}</span>
        <span>{number(source.utf8Bytes)} original bytes</span>
        <span>{number(source.evidenceCount)} evidence occurrences</span>
        <span>{number(source.omissionCount)} omitted blocks</span>
        <button type="button" className="text-button" aria-expanded={showSourceDetails}
          onClick={() => setShowSourceDetails(!showSourceDetails)}>{showSourceDetails ? "Hide" : "Show"} source identity</button>
      </div>}
      {source && showSourceDetails && <div className="source-identity"><Hash label="Source ID" value={source.id} /><Hash label="Original source hash" value={source.hash} /><Metadata value={source} label="Source metadata" /></div>}
      {source && view.opened ? <div className="comparison-grid" key={source.id}>
        <TextPanel session={session} summary={summary} target={{ view: "original", sourceId: source.id }}
          title="Original source" description="Exact original source, shown with safe display escapes."
          downloadTarget={{ kind: "handle", handle: source.handle }} />
        <TextPanel session={session} summary={summary} target={{ view: "prepared", sourceId: source.id }}
          title="Prepared source" description="This source’s rendered mappings joined together; excludes global payload framing." />
      </div> : <Empty title={source ? "Compare without loading the whole source" : "No sources in this receipt"}>
        {source ? "Open the first bounded page of original and prepared text. Each side has independent page controls; omitted blocks remain inspectable and restorable in the ledger."
          : "Refresh to inspect the current validated receipt."}
      </Empty>}
    </> : <>
      <div className="payload-intro">
        <div><h3>The actual prepared payload</h3><p>All sources and all framing, in their real output order. This is the payload bound to the digest in your approval—not just a per-source reconstruction.</p></div>
        {!view.opened && <button type="button" className="button secondary"
          onClick={() => onChange({ ...view, opened: true })}>Inspect payload · first page</button>}
      </div>
      {view.opened ? <TextPanel session={session} summary={summary} target={{ view: "prepared" }}
        title="Full prepared payload" description="Actual payload including framing. Pages are fetched only as requested." />
        : <Empty title="Full payload available, not preloaded">Inspect a bounded first page, then follow the returned page boundaries. Merely inspecting it sends nothing to a model or agent.</Empty>}
    </>}
  </>;
}
