import type { AuditDashboardData, AuditModeFilter, AuditSessionDetail } from "@context-overflow/observability/dashboard";

export interface Filters { mode: AuditModeFilter; from: string; to: string; fromTime: string; toTime: string }
const capability = new URLSearchParams(window.location.hash.slice(1)).get("token");

export function initialMode(): AuditModeFilter {
  const value = document.querySelector<HTMLMetaElement>('meta[name="audit-mode"]')?.content;
  return value === "simulated-test" || value === "offline-eval" || value === "live-eval" ? value : "interactive";
}

async function request<T>(path: string, signal: AbortSignal): Promise<T> {
  if (capability === null) throw new Error("Open the complete capability URL printed by the dashboard command.");
  const response = await fetch(path, {
    signal, headers: { "x-context-overflow-audit": capability }, cache: "no-store",
  });
  if (!response.ok) {
    const body: { error?: { message?: string } } = await response.json();
    throw new Error(body.error?.message ?? `The local audit reader returned HTTP ${response.status}.`);
  }
  return response.json();
}

export function dashboardData(filters: Filters, signal: AbortSignal): Promise<AuditDashboardData> {
  const query = new URLSearchParams({ mode: filters.mode });
  if (filters.from !== "") query.set("from", filters.from);
  if (filters.to !== "") query.set("to", filters.to);
  if (filters.fromTime !== "") query.set("fromTime", filters.fromTime);
  if (filters.toTime !== "") query.set("toTime", filters.toTime);
  return request(`/api/audit/metrics?${query}`, signal);
}

export function sessionData(id: string, asOf: string, offset: number, signal: AbortSignal): Promise<AuditSessionDetail> {
  const query = new URLSearchParams({ asOf, offset: String(offset), limit: "80" });
  return request(`/api/audit/sessions/${encodeURIComponent(id)}?${query}`, signal);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The local audit data could not be read.";
}
