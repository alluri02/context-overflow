import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { safeDisplay } from "@context-overflow/review/display";
import type { TextPage } from "@context-overflow/review";

export const number = (value: number): string => value.toLocaleString("en-US");
export const display = (value: string): string => safeDisplay(value);
export const humanize = (value: string): string => display(value.replaceAll("-", " "));

export function Hash({ value, label }: { value: string; label: string }) {
  return <div className="identity-value"><span className="field-label">{label}</span><code>{display(value)}</code></div>;
}

export function Metadata({ value, label = "All occurrence metadata" }: { value: unknown; label?: string }) {
  return <details className="metadata-details">
    <summary>{label}</summary>
    <pre className="metadata-text" tabIndex={0} aria-label={label}>{display(JSON.stringify(value, null, 2) ?? "null")}</pre>
  </details>;
}

export function Range({ value, label = "Source range" }: { value: TextPage["range"]; label?: string }) {
  return <span className="range-label">
    {label}: UTF-16 [{number(value.utf16.start)}, {number(value.utf16.end)}) · UTF-8 bytes [{number(value.utf8.start)}, {number(value.utf8.end)})
  </span>;
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return <div className="empty-state"><span className="empty-symbol" aria-hidden="true">[ · ]</span><h3>{title}</h3><p>{children}</p></div>;
}

export function SectionHeading({ step, title, id, children }: { step: string; title: string; id?: string; children?: ReactNode }) {
  return <div className="section-heading">
    <span className="step" aria-hidden="true">{step}</span>
    <div><h2 id={id}>{title}</h2>{children && <p>{children}</p>}</div>
  </div>;
}

export function Pagination({
  label, offset, end, total, canPrevious, nextOffset, loading, previous, next, first,
}: {
  label: string;
  offset: number;
  end: number;
  total: number | null;
  canPrevious: boolean;
  nextOffset: number | null;
  loading: boolean;
  previous: () => void;
  next: () => void;
  first: () => void;
}) {
  return <nav className="pagination" aria-label={`${label} pagination`}>
    <span className="page-count">{loading ? "Loading bounded page…" : total === 0 ? "No items" : `${number(offset)}–${number(end)} of ${number(total ?? 0)}`}</span>
    <div className="button-group">
      <button type="button" className="button subtle compact" onClick={first} disabled={!canPrevious || loading} aria-label={`${label}: first page`}>First</button>
      <button type="button" className="button secondary compact" onClick={previous} disabled={!canPrevious || loading} aria-label={`${label}: previous page`}>← Previous</button>
      <button type="button" className="button secondary compact" onClick={next} disabled={nextOffset === null || loading} aria-label={`${label}: next page`}>Next →</button>
    </div>
  </nav>;
}

export function useInspectionPage<T extends { nextOffset: number | null }>(
  identity: string,
  load: (offset: number, signal: AbortSignal) => Promise<T>,
) {
  const [history, setHistory] = useState({ identity, offsets: [0] });
  const [result, setResult] = useState<{ identity: string; offset: number; page: T } | null>(null);
  const serial = useRef(0);
  const offsets = history.identity === identity ? history.offsets : [0];
  const offset = offsets.at(-1) ?? 0;
  const page = result?.identity === identity && result.offset === offset ? result.page : null;

  // Register loads before paint so approval cannot briefly enable between pages.
  useLayoutEffect(() => {
    const request = ++serial.current;
    const controller = new AbortController();
    setResult(null);
    void load(offset, controller.signal).then((loaded) => {
      if (!controller.signal.aborted && request === serial.current) setResult({ identity, offset, page: loaded });
    }).catch(() => {
      // The shared request coordinator clears the entire snapshot on failure.
    });
    return () => {
      serial.current += 1;
      controller.abort();
    };
  }, [identity, load, offset]);

  return {
    page,
    offset,
    loading: page === null,
    canPrevious: offsets.length > 1,
    previous: () => setHistory({ identity, offsets: offsets.slice(0, -1).length ? offsets.slice(0, -1) : [0] }),
    first: () => setHistory({ identity, offsets: [0] }),
    next: () => {
      if (page?.nextOffset !== null && page?.nextOffset !== undefined) {
        setHistory({ identity, offsets: [...offsets, page.nextOffset] });
      }
    },
  };
}
