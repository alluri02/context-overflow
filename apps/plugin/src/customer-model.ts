import { hashText } from "@context-overflow/core";
import { HostModelSnapshotSchema, ModelCatalogEntrySchema } from "@context-overflow/model-selection";
import type { CustomerModelPort, HostModelSnapshot, ModelSwitchOutcome } from "@context-overflow/model-selection";

/** The supported experimental session RPC surface; never construct a CopilotClient here. */
export interface JoinedModelSession {
  readonly sessionId: string;
  readonly rpc: { readonly model?: {
    getCurrent(): Promise<unknown>;
    list(): Promise<unknown>;
    switchTo?(input: { modelId: string; requireAvailable: true; runCompactionPreflight: true }): Promise<unknown>;
  } };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function modelId(value: unknown): string | null {
  return typeof value === "string" && /^\S{1,256}$/.test(value) ? value : null;
}

export function parseSessionModelCatalog(value: unknown): HostModelSnapshot["models"] {
  if (!record(value) || !Array.isArray(value.list) || value.list.length > 10_000) {
    throw new TypeError("The host model catalog is unavailable or exceeds the supported bound.");
  }
  const models = value.list.map((entry: unknown) => {
    if (!record(entry)) throw new TypeError("Invalid host model entry.");
    // SDK roster is JsonValue[]. Validate known ID variants; never derive identity from display name.
    const id = modelId(entry.id) ?? modelId(entry.modelId);
    if (id === null || (entry.id !== undefined && entry.modelId !== undefined && entry.id !== entry.modelId)) {
      throw new TypeError("Invalid or ambiguous host model identity.");
    }
    for (const flag of ["enabled", "disabled", "isEnabled", "isDisabled"] as const) {
      if (entry[flag] !== undefined && typeof entry[flag] !== "boolean") throw new TypeError("Invalid host model availability.");
    }
    return ModelCatalogEntrySchema.parse({
      id, name: typeof entry.name === "string" && entry.name.length > 0 ? entry.name : id,
      enabled: entry.enabled !== false && entry.isEnabled !== false && entry.disabled !== true && entry.isDisabled !== true,
    });
  });
  if (new Set(models.map(({ id }) => id)).size !== models.length) throw new TypeError("Duplicate host model identities.");
  return models;
}

async function bounded<T>(operation: () => Promise<T>, signal: AbortSignal, ms: number): Promise<T> {
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise<never>((_, reject) => {
        abort = () => reject(new Error("Host model operation cancelled."));
        signal.addEventListener("abort", abort, { once: true });
        timer = setTimeout(() => reject(new Error("Host model operation timed out.")), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (abort !== undefined) signal.removeEventListener("abort", abort);
  }
}

export function createCustomerModelAdapter(session: JoinedModelSession, deadlineMs = 2_000): CustomerModelPort {
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || deadlineMs > 30_000) throw new RangeError("Invalid host model deadline.");
  let uncertainSwitch = false;
  async function read(signal: AbortSignal): Promise<HostModelSnapshot> {
    let currentModelId: string | null = null;
    let models: HostModelSnapshot["models"] = [];
    let catalogStatus: HostModelSnapshot["catalogStatus"] = "unavailable";
    const api = session.rpc.model;
    await Promise.all([
      (async () => {
        try {
          if (api === undefined) return;
          const current = await bounded(() => api.getCurrent(), signal, deadlineMs);
          currentModelId = record(current) ? modelId(current.modelId) : null;
        } catch { /* Keep independent unknown state; never expose provider errors. */ }
      })(),
      (async () => {
        try {
          if (api === undefined) return;
          models = parseSessionModelCatalog(await bounded(() => api.list(), signal, deadlineMs));
          catalogStatus = "available";
        } catch { /* Never substitute curated policy or price categories for the roster. */ }
      })(),
    ]);
    signal.throwIfAborted();
    const snapshot = { sessionId: session.sessionId, currentModelId, models, catalogStatus };
    return HostModelSnapshotSchema.parse({ ...snapshot, fingerprint: hashText(JSON.stringify(snapshot)) });
  }
  return {
    read,
    async acceptSuggestion(target: string, expected: HostModelSnapshot, signal: AbortSignal): Promise<ModelSwitchOutcome> {
      if (uncertainSwitch) throw new Error("A prior switch is unconfirmed. Check the host model selector; no automatic retry is allowed.");
      const api = session.rpc.model;
      if (api?.switchTo === undefined) throw new Error("This host does not support model changes from the canvas. Use the host model selector.");
      const latest = await read(signal);
      if (latest.sessionId !== expected.sessionId || latest.fingerprint !== expected.fingerprint
        || latest.currentModelId === null || latest.catalogStatus !== "available"
        || !latest.models.some(({ id, enabled }) => id === target && enabled)) {
        throw new Error("The host model or catalog changed. Refresh model advice before accepting.");
      }
      signal.throwIfAborted();
      // No automatic retry/rollback after a mutating RPC with an uncertain outcome.
      uncertainSwitch = true;
      try {
        const response = await bounded(() => {
          signal.throwIfAborted();
          return api.switchTo!({ modelId: target, requireAvailable: true, runCompactionPreflight: true });
        }, signal, deadlineMs);
        const observed = await bounded(() => api.getCurrent(), signal, deadlineMs);
        const currentModelId = record(observed) ? modelId(observed.modelId) : null;
        const confirmed = record(response) && response.deferred !== true && response.confirmation === undefined
          && response.modelId === target && currentModelId === target;
        if (confirmed) uncertainSwitch = false;
        return { confirmed, currentModelId };
      } catch {
        return { confirmed: false, currentModelId: null };
      }
    },
  };
}