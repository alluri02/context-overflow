import { useCallback, useEffect, useRef, useState } from "react";
import type { AuditDashboardData, AuditSessionDetail } from "@context-overflow/observability/dashboard";
import { dashboardData, errorMessage, sessionData } from "./api.js";
import type { Filters } from "./api.js";

export function useDashboard(filters: Filters) {
  const [data, setData] = useState<AuditDashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [revalidating, setRevalidating] = useState(false);
  const [revision, setRevision] = useState(0);
  const trigger = useRef<"manual" | "auto">("manual");
  const seenRevision = useRef(0);
  const refresh = useCallback(() => { trigger.current = "manual"; setRevision((value) => value + 1); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const isRevalidation = revision !== seenRevision.current;
    const silent = isRevalidation && trigger.current === "auto";
    seenRevision.current = revision;
    if (isRevalidation) { if (!silent) setRevalidating(true); } else setLoading(true);
    setError(null);
    void dashboardData(filters, controller.signal).then((result) => {
      if (!controller.signal.aborted) setData(result);
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    }).finally(() => {
      if (!controller.signal.aborted) { setLoading(false); setRevalidating(false); }
    });
    return () => controller.abort();
  }, [filters.mode, filters.from, filters.to, filters.fromTime, filters.toTime, revision]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) { trigger.current = "auto"; setRevision((value) => value + 1); } }, 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const matches = data?.filters.mode === filters.mode
    && (data.filters.from ?? "") === filters.from && (data.filters.to ?? "") === filters.to
    && (data.filters.fromTime ?? "") === filters.fromTime && (data.filters.toTime ?? "") === filters.toTime;
  return { data: matches ? data : null, loading, revalidating, error, refresh };
}

export function useSession(id: string, asOf: string) {
  const [data, setData] = useState<AuditSessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [revision, setRevision] = useState(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setData(null);
    setError(null);
    void sessionData(id, asOf, 0, controller.signal).then((result) => {
      if (!controller.signal.aborted) setData(result);
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [id, asOf, revision]);
  const loadMore = async () => {
    const controller = active.current;
    const offset = data?.timeline.nextOffset;
    if (controller === null || controller.signal.aborted || offset === null || offset === undefined || more) return;
    setMore(true);
    setError(null);
    try {
      const next = await sessionData(id, asOf, offset, controller.signal);
      if (!controller.signal.aborted) setData((previous) => previous === null ? next : {
        ...previous,
        timeline: {
          ...next.timeline,
          offset: 0,
          events: [...new Map([...previous.timeline.events, ...next.timeline.events].map((event) => [event.id, event])).values()],
        },
      });
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorMessage(failure));
    } finally {
      if (!controller.signal.aborted) setMore(false);
    }
  };
  return { data, error, loading, more, loadMore, retry: () => setRevision((value) => value + 1) };
}
