import { useCallback, useEffect, useRef, useState } from "react";
import type {
  EvidenceCoverageDelta, PageRequest, ReceiptSummary, ReviewBinding, ReviewRetrievalTarget, ReviewSection, TextRequest,
} from "@context-overflow/review";
import {
  asReceiptError, assertDecisionTransition, bindingKey, bootstrap, invalidResponse, parsePage, parseSummary,
  parseEvidenceAddition, parseText, postJson, receiptCoveragePercent, ReceiptError, retrieve, uploadEvidence,
} from "./api";

type Change =
  | { kind: "restore"; transformationId: string }
  | { kind: "reprepare" }
  | { kind: "decision"; choice: "approve" | "reject" };

interface LiveState {
  summary: ReceiptSummary | null;
  csrf: string;
  epoch: number;
  error: ReceiptError | null;
  operation: AbortController | null;
  requests: Map<number, AbortController>;
  acknowledgment: string | null;
  nextRequest: number;
  evidenceUploadEnabled: boolean;
}

function superseded(): DOMException {
  return new DOMException("This inspection was superseded.", "AbortError");
}

export function useReceipt() {
  const [summary, setSummary] = useState<ReceiptSummary | null>(null);
  const [error, setError] = useState<ReceiptError | null>(null);
  const [loading, setLoading] = useState<string | null>("Connecting to the local receipt…");
  const [pending, setPending] = useState(0);
  const [acknowledgment, setAcknowledgment] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [initialSection, setInitialSection] = useState<ReviewSection>("evidence");
  const [evidenceDelta, setEvidenceDelta] = useState<EvidenceCoverageDelta | null>(null);
  const [evidenceUploadEnabled, setEvidenceUploadEnabled] = useState(false);
  const alive = useRef(true);
  const live = useRef<LiveState>({
    summary: null, csrf: "", epoch: 0, error: null, operation: null,
    requests: new Map(), acknowledgment: null, nextRequest: 0, evidenceUploadEnabled: false,
  });

  const invalidate = useCallback(() => {
    const state = live.current;
    state.epoch += 1;
    state.operation?.abort();
    state.operation = null;
    for (const controller of state.requests.values()) controller.abort();
    state.requests.clear();
    state.summary = null;
    state.acknowledgment = null;
    if (alive.current) {
      setSummary(null);
      setAcknowledgment(null);
      setPending(0);
      setEvidenceDelta(null);
    }
  }, []);

  const fail = useCallback((failure: unknown) => {
    const problem = asReceiptError(failure);
    invalidate();
    live.current.error = problem;
    if (alive.current) {
      setError(problem);
      setLoading(null);
      setNotice("");
    }
  }, [invalidate]);

  const current = useCallback((binding: ReviewBinding) => {
    const state = live.current;
    return state.summary !== null && state.error === null && state.operation === null
      && bindingKey(state.summary.binding) === bindingKey(binding);
  }, []);

  const replaceSummary = useCallback(async (
    label: string,
    work: (signal: AbortSignal) => Promise<ReceiptSummary>,
    message: string,
    section?: ReviewSection,
  ) => {
    if (live.current.operation !== null) return;
    invalidate();
    const state = live.current;
    const epoch = state.epoch;
    const controller = new AbortController();
    state.operation = controller;
    state.error = null;
    setError(null);
    setLoading(label);
    setNotice("");
    try {
      const next = await work(controller.signal);
      if (controller.signal.aborted || live.current.epoch !== epoch || !alive.current) return;
      state.summary = next;
      state.operation = null;
      setSummary(next);
      setInitialSection(section ?? (next.counts.warnings > 0 ? "warnings" : "evidence"));
      setNotice(message);
      setLoading(null);
    } catch (failure) {
      if (!controller.signal.aborted && live.current.epoch === epoch && alive.current) fail(failure);
    }
  }, [fail, invalidate]);

  const refresh = useCallback(async () => {
    await replaceSummary("Reading the current receipt…", async (signal) => {
      const bootstrapState = await bootstrap(signal);
      signal.throwIfAborted();
      live.current.csrf = bootstrapState.csrfToken;
      live.current.evidenceUploadEnabled = bootstrapState.evidenceUploadEnabled;
      setEvidenceUploadEnabled(bootstrapState.evidenceUploadEnabled);
      return parseSummary(await postJson("/api/receipt", {}, bootstrapState.csrfToken, signal));
    }, "Current receipt loaded. Refresh only reads; it does not start or reopen a review.");
  }, [replaceSummary]);

  const reopen = useCallback(async () => {
    if (live.current.requests.size > 0) return;
    await replaceSummary("Explicitly opening a fresh local review…", async (signal) => {
      const bootstrapState = live.current.csrf === "" ? await bootstrap(signal) : null;
      signal.throwIfAborted();
      if (bootstrapState !== null) {
        live.current.csrf = bootstrapState.csrfToken;
        live.current.evidenceUploadEnabled = bootstrapState.evidenceUploadEnabled;
        setEvidenceUploadEnabled(bootstrapState.evidenceUploadEnabled);
      }
      const next = parseSummary(await postJson("/api/reopen", {}, live.current.csrf, signal));
      if (next.status !== "pending") throw invalidResponse();
      return next;
    }, "A fresh pending review is open. It supersedes the previous active review for this trusted store.");
  }, [replaceSummary]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
      invalidate();
    };
  }, [invalidate, refresh]);

  const read = useCallback(async <T,>(
    binding: ReviewBinding,
    signal: AbortSignal,
    work: (csrf: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    if (!current(binding) || signal.aborted) throw superseded();
    const state = live.current;
    const epoch = state.epoch;
    const id = ++state.nextRequest;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    state.requests.set(id, controller);
    setPending(state.requests.size);
    try {
      const result = await work(state.csrf, controller.signal);
      if (controller.signal.aborted || state.epoch !== epoch || !current(binding)) throw superseded();
      return result;
    } catch (failure) {
      if (state.epoch !== epoch || !alive.current) throw superseded();
      // Closing a panel must not hide a server refusal already observed for this binding.
      if (controller.signal.aborted && !(failure instanceof ReceiptError)) throw superseded();
      fail(failure);
      throw asReceiptError(failure);
    } finally {
      signal.removeEventListener("abort", abort);
      state.requests.delete(id);
      if (alive.current) setPending(state.requests.size);
    }
  }, [current, fail]);

  const readPage = useCallback((binding: ReviewBinding, request: PageRequest, signal: AbortSignal) => (
    read(binding, signal, async (csrf, activeSignal) => (
      parsePage(await postJson("/api/page", { binding, request }, csrf, activeSignal), binding, request)
    ))
  ), [read]);

  const readText = useCallback((binding: ReviewBinding, request: TextRequest, signal: AbortSignal) => (
    read(binding, signal, async (csrf, activeSignal) => {
      const page = parseText(await postJson("/api/text", { binding, request }, csrf, activeSignal), binding, request);
      const snapshot = live.current.summary;
      if (snapshot === null || !current(binding)) throw superseded();
      if (request.view === "original") {
        const source = snapshot.sources.find((item) => item.id === request.sourceId);
        if (!source || page.hash !== source.hash || page.totalUtf8 !== source.utf8Bytes || page.totalUtf16 !== source.utf16Units) throw invalidResponse();
      } else if (request.view === "prepared" && request.sourceId === undefined) {
        if (page.totalUtf8 !== snapshot.prepared.utf8Bytes || page.totalUtf16 !== snapshot.prepared.utf16Units) throw invalidResponse();
      }
      return page;
    })
  ), [current, read]);

  const acknowledge = useCallback((binding: ReviewBinding, checked: boolean) => {
    if (checked && (!current(binding) || live.current.requests.size > 0)) return;
    const key = checked ? bindingKey(binding) : null;
    live.current.acknowledgment = key;
    setAcknowledgment(key);
  }, [current]);

  const change = useCallback(async (binding: ReviewBinding, action: Change) => {
    if (!current(binding) || live.current.requests.size > 0) return;
    const previous = live.current.summary;
    if (previous === null) return;
    if (action.kind === "decision" && action.choice === "approve"
      && (previous.status !== "pending"
        || (previous.schemaVersion === 1
          ? previous.readiness.status !== "ready"
          : previous.gate.decision !== "proceed")
        || live.current.acknowledgment !== bindingKey(binding))) return;
    const label = action.kind === "restore" ? "Restoring the exact omitted block and validating a new receipt…"
      : action.kind === "reprepare" ? "Preparing and validating a fresh pending revision…"
        : action.choice === "approve" ? "Recording your explicit local approval…" : "Recording local rejection…";
    const message = action.kind === "restore" ? "Exact block restored. This is a new pending case; inspect its fresh counts and restoration history before deciding."
      : action.kind === "reprepare" ? "Reprepared locally. Restoration choices are retained, but all previous decisions and acknowledgments are cleared."
        : action.choice === "approve" ? "Approved locally. Nothing sent." : "Rejected locally. Nothing sent or handed off.";
    await replaceSummary(label, async (signal) => {
      const route = action.kind === "restore" ? "/api/restore"
        : action.kind === "reprepare" ? "/api/reprepare" : "/api/decision";
      const body = action.kind === "restore" ? { binding, transformationId: action.transformationId }
        : action.kind === "reprepare" ? { binding } : { binding, choice: action.choice };
      const next = parseSummary(await postJson(route, body, live.current.csrf, signal));
      if (next.binding.anchorCaseHandle !== binding.anchorCaseHandle
        || bindingKey(next.binding) === bindingKey(binding)
        || (next.binding.generation === binding.generation && next.binding.revision <= binding.revision)) {
        throw invalidResponse();
      }
      if (action.kind === "decision") {
        assertDecisionTransition(next, binding, action.choice);
      } else if (next.status !== "pending") {
        throw invalidResponse();
      }
      return next;
    }, message, action.kind === "restore" ? "restorations" : undefined);
  }, [current, replaceSummary]);

  const download = useCallback(async (binding: ReviewBinding, target: ReviewRetrievalTarget) => {
    const controller = new AbortController();
    try {
      const blob = await read(binding, controller.signal, (csrf, signal) => retrieve(binding, target, csrf, signal));
      if (!current(binding)) return;
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = "context-content.txt";
        document.body.append(link);
        try { link.click(); } finally { link.remove(); }
        setNotice("Exact UTF-8 download requested locally. Downloading does not restore an omission or approve a review.");
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    } catch (failure) {
      if (current(binding)) fail(failure);
    }
  }, [current, fail, read]);

  const addEvidence = useCallback(async (binding: ReviewBinding, file: File, sourceId: string): Promise<boolean> => {
    if (!current(binding) || live.current.requests.size > 0 || !live.current.evidenceUploadEnabled) return false;
    const previous = live.current.summary;
    if (previous === null) return false;
    invalidate();
    const state = live.current;
    const epoch = state.epoch;
    const controller = new AbortController();
    state.operation = controller;
    state.error = null;
    setError(null);
    setLoading("Adding the selected local evidence and validating a fresh pending review…");
    setNotice("");
    try {
      const result = parseEvidenceAddition(await uploadEvidence(binding, sourceId, file, state.csrf, controller.signal));
      const next = result.receipt;
      if (controller.signal.aborted || live.current.epoch !== epoch || !alive.current) return false;
      if (next.binding.anchorCaseHandle !== binding.anchorCaseHandle
        || bindingKey(next.binding) === bindingKey(binding)
        || next.status !== "pending"
        || next.counts.sources !== previous.counts.sources + 1
        || result.delta.before !== receiptCoveragePercent(previous)) {
        throw invalidResponse();
      }
      state.summary = next;
      state.operation = null;
      setSummary(next);
      setInitialSection(next.counts.warnings > 0 ? "warnings" : "evidence");
      setEvidenceDelta(result.delta);
      setNotice(`Added ${file.name} as ${sourceId}. This is a new pending review; prior approval and restorations are not carried forward.`);
      setLoading(null);
      return true;
    } catch (failure) {
      if (!controller.signal.aborted && live.current.epoch === epoch && alive.current) fail(failure);
      return false;
    }
  }, [current, fail, invalidate]);

  const busy = loading !== null || pending > 0;
  const acknowledged = summary !== null && acknowledgment === bindingKey(summary.binding);
  const canApprove = summary !== null && error === null && !busy && acknowledged
    && summary.status === "pending"
    && (summary.schemaVersion === 1
      ? summary.readiness.status === "ready"
      : summary.gate.decision === "proceed");

  return {
    summary, error, loading, pending, notice, initialSection, busy, acknowledged, canApprove,
    evidenceDelta, evidenceUploadEnabled,
    refresh, reopen, readPage, readText, change, download, acknowledge, addEvidence,
  };
}

export type ReceiptSession = ReturnType<typeof useReceipt>;
