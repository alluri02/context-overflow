import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReviewBinding } from "@context-overflow/review";
import { z } from "zod";
import { display, humanize } from "./components";

const nonnegativeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const ModelAdviceSchema = z.object({
  schemaVersion: z.literal(1),
  adviceId: z.uuid(),
  result: z.object({
    binding: z.object({
      promptDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
      reviewGeneration: z.uuid(),
      reviewRevision: nonnegativeInteger,
    }),
    status: z.enum(["ready", "unavailable"]),
    action: z.enum(["keep-current", "recommend-model", "gather-evidence"]),
    recommendedModelId: z.string().min(1).nullable(),
    inputTokens: z.object({
      count: nonnegativeInteger,
      tokenizer: z.object({ method: z.enum(["estimate", "exact"]) }),
    }),
    reasons: z.array(z.string()),
  }),
  availableModels: z.array(z.object({ id: z.string().min(1).max(256), name: z.string().max(512), enabled: z.boolean() })).max(10_000),
  catalogStatus: z.enum(["available", "unavailable"]),
  observedCurrentModelId: z.string().min(1).nullable(),
  policyVersion: z.string(),
  currentContextWindowTokens: nonnegativeInteger.nullable(),
  currentModelCostPerMillionTokens: z.number().positive().nullable(),
  recommendedModelCostPerMillionTokens: z.number().positive().nullable(),
  facts: z.array(z.object({ id: z.string(), detected: z.boolean(), reason: z.string() })),
  decision: z.enum(["pending", "accepted", "rejected", "unconfirmed", "unavailable"]),
  canAccept: z.boolean(),
  message: z.string(),
});
type ModelAdvice = z.infer<typeof ModelAdviceSchema>;

const BootstrapSchema = z.object({
  csrfToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  modelReviewEnabled: z.boolean().optional(),
});
const failureMessage = "Model review could not be confirmed. Refresh to check the current host model before another decision. Nothing was sent or approved by this panel.";

// The shared transport has a closed receipt-only route union and its bootstrap
// strips capability fields. Keep this bounded same-origin transport local rather
// than widening unrelated receipt APIs or bypassing their types with a cast.
async function modelRequest(
  route: "/api/bootstrap" | "/api/model-review" | "/api/model-decision",
  signal: AbortSignal,
  csrf?: string,
  body?: unknown,
): Promise<unknown> {
  if (window.location.hostname !== "127.0.0.1" || !["http:", "https:"].includes(window.location.protocol)) {
    throw new Error(failureMessage);
  }
  const serialized = body === undefined ? undefined : JSON.stringify(body);
  if (serialized !== undefined && (!csrf || new TextEncoder().encode(serialized).byteLength > 8_192)) {
    throw new Error(failureMessage);
  }
  const response = await fetch(route, {
    method: serialized === undefined ? "GET" : "POST",
    ...(serialized === undefined ? {} : { body: serialized }),
    headers: {
      Accept: "application/json",
      ...(serialized === undefined ? {} : { "Content-Type": "application/json", "X-Context-Overflow-CSRF": csrf ?? "" }),
    },
    cache: "no-store",
    credentials: "omit",
    mode: "same-origin",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (!response.ok || !response.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    await response.body?.cancel();
    throw new Error(failureMessage);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error(failureMessage);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > (route === "/api/bootstrap" ? 256 * 1024 : 48 * 1024 * 1024)) {
        await reader.cancel();
        throw new Error(failureMessage);
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text) as unknown;
  } finally {
    reader.releaseLock();
  }
}

function parseAdvice(input: unknown, binding: ReviewBinding): ModelAdvice {
  const advice = ModelAdviceSchema.parse(input);
  if (advice.result.binding.reviewGeneration !== binding.generation
    || advice.result.binding.reviewRevision !== binding.revision
    || new Set(advice.availableModels.map(({ id }) => id)).size !== advice.availableModels.length) {
    throw new Error(failureMessage);
  }
  return advice;
}

function canAccept(advice: ModelAdvice): boolean {
  return advice.canAccept && advice.decision === "pending" && advice.result.status === "ready"
    && advice.result.action === "recommend-model" && advice.catalogStatus === "available"
    && advice.result.recommendedModelId !== advice.observedCurrentModelId
    && advice.availableModels.some(({ id, enabled }) => enabled && id === advice.result.recommendedModelId);
}

function canReject(advice: ModelAdvice): boolean {
  return advice.decision === "pending" && advice.result.action === "recommend-model"
    && advice.result.recommendedModelId !== null;
}

function BoundModelAdvicePanel({ binding, originalTokens }: { binding: ReviewBinding; originalTokens: number }) {
  const titleId = useId();
  const [enabled, setEnabled] = useState(false);
  const [advice, setAdvice] = useState<ModelAdvice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const csrf = useRef("");
  const sequence = useRef(0);
  const operation = useRef<AbortController | null>(null);
  const currentAdvice = useRef<ModelAdvice | null>(null);

  const perform = useCallback(async (choice?: "accept" | "reject") => {
    const previous = currentAdvice.current;
    if (choice !== undefined && (operation.current !== null || previous === null
      || !(choice === "accept" ? canAccept(previous) : canReject(previous)))) return;
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    const requestSequence = ++sequence.current;
    const current = () => sequence.current === requestSequence && !controller.signal.aborted;
    currentAdvice.current = null;
    setAdvice(null);
    setBusy(true);
    setError("");
    try {
      if (choice === undefined) {
        const bootstrap = BootstrapSchema.parse(await modelRequest("/api/bootstrap", controller.signal));
        if (!current()) return;
        setEnabled(bootstrap.modelReviewEnabled === true);
        if (bootstrap.modelReviewEnabled !== true) return;
        csrf.current = bootstrap.csrfToken;
      }
      const input = choice === undefined
        ? await modelRequest("/api/model-review", controller.signal, csrf.current, { binding })
        : await modelRequest("/api/model-decision", controller.signal, csrf.current, { binding, adviceId: previous!.adviceId, choice });
      if (!current()) return;
      const next = parseAdvice(input, binding);
      // A decision response must describe the exact advice the user acted on.
      if (choice !== undefined && (next.adviceId !== previous!.adviceId
        || next.result.binding.promptDigest !== previous!.result.binding.promptDigest)) throw new Error(failureMessage);
      currentAdvice.current = next;
      setAdvice(next);
    } catch {
      if (current()) setError(failureMessage);
    } finally {
      if (current()) {
        operation.current = null;
        setBusy(false);
      }
    }
  }, [binding]);

  useEffect(() => {
    void perform();
    return () => {
      sequence.current += 1;
      operation.current?.abort();
      operation.current = null;
      currentAdvice.current = null;
    };
  }, [perform]);

  // Older/unconfigured servers have no model capability: no panel or action.
  if (!enabled) return null;
  const modelName = (id: string | null) => {
    if (id === null) return "Unknown / unavailable";
    const model = advice?.availableModels.find((entry) => entry.id === id);
    return model ? `${display(model.name)} (${display(id)})` : display(id);
  };
  return <section className="warning-card" aria-labelledby={titleId} aria-busy={busy}>
    <div className="card-title-row">
      <h3 id={titleId}>Model suggestion</h3>
      {advice && <span className="badge neutral">{humanize(advice.decision)}</span>}
    </div>
    <p><strong>No automatic switching; accept changes the host model after checks.</strong>{" "}
      Accepting only changes the host model. It does not send a prompt, approve this receipt, or invoke an agent.</p>
    {busy && <p role="status">Checking model review…</p>}
    {error && <p role="alert">{error}</p>}
    {advice && <>
      <div className="warning-counts">
        <div className="warning-count"><span>Current host model (observed)</span><strong>{modelName(advice.observedCurrentModelId)}</strong></div>
        <div className="warning-count"><span>Suggested model</span><strong>{advice.result.recommendedModelId === null ? "No model change suggested" : modelName(advice.result.recommendedModelId)}</strong></div>
      </div>
      <p role="status">{display(advice.message)}</p>
      <h4>Reasons</h4>
      {advice.result.reasons.length === 0 ? <p>No reasons available.</p>
        : <ul>{advice.result.reasons.map((reason, index) => <li key={index}>{display(reason)}</li>)}</ul>}
      {advice.currentModelCostPerMillionTokens !== null
        && originalTokens > advice.result.inputTokens.count
        && <p className="model-cost">AI inference cost reduced by <strong>${((originalTokens - advice.result.inputTokens.count) * advice.currentModelCostPerMillionTokens / 1_000_000).toFixed(4)}</strong> per send by context reduction, at the current model's estimated rate.</p>}
      {advice.result.action === "recommend-model"
        && advice.result.recommendedModelId !== null
        && advice.currentModelCostPerMillionTokens !== null
        && advice.recommendedModelCostPerMillionTokens !== null
        && advice.recommendedModelCostPerMillionTokens !== advice.currentModelCostPerMillionTokens
        && <p className="model-cost">Switching models {advice.recommendedModelCostPerMillionTokens > advice.currentModelCostPerMillionTokens ? "increases" : "reduces"} estimated input cost by <strong>${Math.abs(advice.result.inputTokens.count * (advice.recommendedModelCostPerMillionTokens - advice.currentModelCostPerMillionTokens) / 1_000_000).toFixed(4)}</strong> per send.</p>}
    </>}
    <div className="button-group">
      <button type="button" className="button primary" disabled={busy || advice === null || !canAccept(advice)} onClick={() => { void perform("accept"); }}>Accept model suggestion</button>
      <button type="button" className="button danger" disabled={busy || advice === null || !canReject(advice)} onClick={() => { void perform("reject"); }}>Reject suggestion</button>
    </div>
  </section>;
}

export function ModelAdvicePanel({ binding, originalTokens }: { binding: ReviewBinding; originalTokens: number }) {
  // Include the whole binding (including pipeline identity). A new identity
  // unmounts the old panel immediately, before any stale advice can be actionable.
  return <BoundModelAdvicePanel key={JSON.stringify(binding)} binding={binding} originalTokens={originalTokens} />;
}