import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  AUDIT_LIMITS, AuditError, AuditFilterSchema, AuditModeSchema,
  aggregateAudit, auditSessionDetail, readAuditDirectory,
} from "@context-overflow/observability";
import type { AuditDataset, AuditRunMode } from "@context-overflow/observability";

interface Asset { bytes: Buffer; type: string }
class DashboardHttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'",
};

async function loadAssets(mode: AuditRunMode): Promise<Map<string, Asset>> {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  const directory = join(moduleDirectory, "..", basename(moduleDirectory) === "runtime" ? "dashboard-client" : "client");
  const assets = new Map<string, Asset>();
  async function load(path: string, route: string, type: string): Promise<void> {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 3 * 1024 * 1024) {
      throw new DashboardHttpError(500, "invalid-assets", "Rebuild the dashboard's ordinary local assets.");
    }
    const bytes = await readFile(path);
    assets.set(route, { bytes: route === "/" ? Buffer.from(bytes.toString("utf8").replaceAll("__AUDIT_MODE__", mode)) : bytes, type });
  }
  await load(join(directory, "index.html"), "/", "text/html; charset=utf-8");
  const assetDirectory = join(directory, "assets");
  const info = await lstat(assetDirectory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new DashboardHttpError(500, "invalid-assets", "The built asset directory must not be redirected.");
  const files = await readdir(assetDirectory);
  if (files.length > 64) throw new DashboardHttpError(500, "invalid-assets", "The dashboard asset directory exceeds its supported bound.");
  for (const name of files) {
    if (!/^[A-Za-z0-9_-]+\.(?:js|css|svg)$/.test(name)) throw new DashboardHttpError(500, "invalid-assets", "Unexpected dashboard asset; rebuild the workspace.");
    const type = name.endsWith(".js") ? "text/javascript; charset=utf-8" : name.endsWith(".css") ? "text/css; charset=utf-8" : "image/svg+xml";
    await load(join(assetDirectory, name), `/assets/${name}`, type);
  }
  return assets;
}

function send(response: ServerResponse, status: number, bytes: Buffer, type = "application/json; charset=utf-8"): void {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { ...HEADERS, "Content-Type": type, "Content-Length": bytes.byteLength });
  response.end(bytes);
}

function json(response: ServerResponse, value: unknown): void {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.byteLength > AUDIT_LIMITS.maxResponseBytes) {
    throw new DashboardHttpError(413, "response-limit", "The result exceeds the response limit. Select a smaller recording cohort or event page.");
  }
  send(response, 200, bytes);
}

function authorize(request: IncomingMessage, origin: string, token: string): URL {
  if (request.socket.remoteAddress !== "127.0.0.1" && request.socket.remoteAddress !== "::ffff:127.0.0.1") {
    throw new DashboardHttpError(403, "loopback-only", "Only local loopback connections are supported.");
  }
  for (const header of ["host", "origin", "x-context-overflow-audit"]) {
    if (request.rawHeaders.filter((name, index) => index % 2 === 0 && name.toLowerCase() === header).length > 1) {
      throw new DashboardHttpError(400, "duplicate-header", "Duplicate security headers are not accepted.");
    }
  }
  if (request.headers.host !== origin.slice(7) || (request.headers.origin !== undefined && request.headers.origin !== origin)
    || request.headers.forwarded !== undefined || request.headers["x-forwarded-host"] !== undefined) {
    throw new DashboardHttpError(403, "invalid-origin", "Use the exact loopback URL printed by the dashboard command.");
  }
  if (request.method !== "GET") throw new DashboardHttpError(405, "read-only", "This dashboard is read-only. Only GET requests are available.");
  if (request.headers["transfer-encoding"] !== undefined || (request.headers["content-length"] !== undefined && request.headers["content-length"] !== "0")) {
    throw new DashboardHttpError(400, "unexpected-body", "Read-only dashboard requests do not accept a body.");
  }
  const url = new URL(request.url ?? "/", origin);
  if (url.origin !== origin) throw new DashboardHttpError(403, "invalid-origin", "Absolute requests must use this dashboard origin.");
  const site = request.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") {
    throw new DashboardHttpError(403, "cross-site", "Cross-origin access to local audit data is not allowed.");
  }
  if (url.pathname.startsWith("/api/")) {
    const supplied = request.headers["x-context-overflow-audit"];
    if (typeof supplied !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(supplied)
      || !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
      throw new DashboardHttpError(403, "invalid-capability", "Open the capability URL printed by the dashboard command.");
    }
  } else if (url.search !== "") {
    throw new DashboardHttpError(404, "not-found", "Static dashboard routes do not accept query parameters.");
  }
  return url;
}

function query(url: URL, allowed: readonly string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    if (!allowed.includes(key) || Object.hasOwn(result, key) || value.length > 64) {
      throw new DashboardHttpError(400, "invalid-query", "Use unique, bounded, supported dashboard filters.");
    }
    result[key] = value;
  }
  return result;
}

function pageNumber(value: string | undefined, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > maximum) {
    throw new DashboardHttpError(400, "invalid-page", "Use a bounded nonnegative decimal page selector.");
  }
  return Number(value);
}

function failure(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof DashboardHttpError) return error;
  if (error instanceof AuditError) {
    return { status: error.code === "session-not-found" ? 404 : error.code === "invalid-query" ? 400 : 503, code: error.code, message: error.message };
  }
  return { status: 500, code: "dashboard-failure", message: "The dashboard could not complete this read. The failure was reported; no substitute data was returned." };
}

export interface AuditDashboardOptions {
  auditRoot: string;
  port?: number;
  defaultMode?: AuditRunMode;
  onError?: (code: string) => void;
}

export async function startAuditDashboard(options: AuditDashboardOptions): Promise<{ url: string; close: () => Promise<void> }> {
  if (!isAbsolute(options.auditRoot)) throw new AuditError("unsafe-audit-path", "Pin an absolute local audit root before starting the dashboard.");
  const port = z.number().int().min(0).max(65_535).parse(options.port ?? 0);
  const mode = AuditModeSchema.parse(options.defaultMode ?? "interactive");
  const assets = await loadAssets(mode);
  const token = randomBytes(32).toString("base64url");
  const onError = options.onError ?? ((code: string) => { process.stderr.write(`Context Overflow dashboard: [${code}]\n`); });
  let origin = "";
  let active = 0;
  let pending: Promise<AuditDataset> | null = null;
  let cached: AuditDataset | null = null;
  let expires = 0;
  function dataset(): Promise<AuditDataset> {
    if (cached !== null && Date.now() < expires) return Promise.resolve(cached);
    if (pending !== null) return pending;
    pending = readAuditDirectory(options.auditRoot).then((value) => {
      cached = value;
      expires = Date.now() + 1_000;
      return value;
    }).finally(() => { pending = null; });
    return pending;
  }
  const server = createServer({ maxHeaderSize: 8_192, requestTimeout: 15_000, headersTimeout: 5_000, keepAliveTimeout: 1_000 }, (request, response) => {
    async function handle(): Promise<void> {
      const url = authorize(request, origin, token);
      if (!url.pathname.startsWith("/api/")) {
        const asset = assets.get(url.pathname);
        if (asset === undefined) throw new DashboardHttpError(404, "not-found", "Unknown dashboard resource.");
        send(response, 200, asset.bytes, asset.type);
        return;
      }
      if (active >= 4) throw new DashboardHttpError(429, "busy", "The local audit reader is busy. Retry after the current read completes.");
      active += 1;
      try {
        if (url.pathname === "/api/audit/metrics" || url.pathname === "/api/audit/sessions") {
          const parameters = query(url, ["mode", "from", "to", "fromTime", "toTime", "asOf", ...(url.pathname.endsWith("/sessions") ? ["offset", "limit"] : [])]);
          const { offset, limit, ...filters } = parameters;
          const parsed = AuditFilterSchema.safeParse({ mode, ...filters });
          if (!parsed.success) throw new DashboardHttpError(400, "invalid-query", `Use supported modes, valid UTC dates, and an ordered date range. ${parsed.error.issues[0]?.message ?? "Invalid filter."}`);
          const result = aggregateAudit(await dataset(), parsed.data);
          if (url.pathname.endsWith("/sessions")) {
            const start = pageNumber(offset, 0, AUDIT_LIMITS.maxSessions);
            const take = pageNumber(limit, 25, 100);
            if (take === 0 || start > result.sessions.length) throw new DashboardHttpError(400, "invalid-page", "Select a nonempty page within the session list.");
            const end = Math.min(result.sessions.length, start + take);
            json(response, { sessions: result.sessions.slice(start, end), total: result.sessions.length, offset: start, nextOffset: end < result.sessions.length ? end : null, asOf: result.asOf });
          } else json(response, result);
          return;
        }
        const detail = /^\/api\/audit\/sessions\/([0-9a-f-]{36})$/i.exec(url.pathname);
        if (detail?.[1] !== undefined && z.uuid().safeParse(detail[1]).success) {
          const parameters = query(url, ["offset", "limit", "asOf"]);
          json(response, auditSessionDetail(await dataset(), detail[1], {
            offset: pageNumber(parameters.offset, 0, AUDIT_LIMITS.maxEventsPerSession),
            limit: pageNumber(parameters.limit, 80, 200),
            ...(parameters.asOf === undefined ? {} : { asOf: parameters.asOf }),
          }));
          return;
        }
        throw new DashboardHttpError(404, "not-found", "Unknown read-only audit endpoint.");
      } finally {
        active -= 1;
      }
    }
    void handle().catch((error: unknown) => {
      const result = failure(error);
      if (result.status >= 500) onError(result.code);
      request.resume();
      send(response, result.status, Buffer.from(JSON.stringify({ error: { code: result.code, message: result.message } })));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new DashboardHttpError(500, "listen-failed", "The dashboard has no usable loopback address."));
        return;
      }
      origin = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
  return {
    url: `${origin}/#token=${token}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error === undefined ? resolve() : reject(error));
      server.closeIdleConnections();
    }),
  };
}
