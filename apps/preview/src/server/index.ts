import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  ContractError, INTAKE_LIMITS, IdentifierSchema, SourceError, compareSufficiency, decodeUtf8,
} from "@context-overflow/core";
import { IntegrityError, PreparationLimitError } from "@context-overflow/reducer";
import { StoreError } from "@context-overflow/retrieval";
import type { ReviewStore } from "@context-overflow/retrieval";
import {
  AddedEvidenceSchema, PageRequestSchema, REVIEW_LIMITS, ReviewBindingSchema, ReviewError,
  ReviewRetrievalTargetSchema, TextRequestSchema, createReceiptSummary, inspectReceipt, receiptPage,
  reprepareReview, restoreReview, retrieveReviewContent, reviewText, startReview,
} from "@context-overflow/review";
import type { AddedEvidence, ReviewBinding, ValidatedReview } from "@context-overflow/review";
import { recordUserDecision } from "@context-overflow/review/interactive";

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const EmptySchema = z.strictObject({});
const BindingRequestSchema = z.strictObject({ binding: ReviewBindingSchema });
const PageSchema = z.strictObject({ binding: ReviewBindingSchema, request: PageRequestSchema });
const TextSchema = z.strictObject({ binding: ReviewBindingSchema, request: TextRequestSchema });
const RestoreSchema = z.strictObject({ binding: ReviewBindingSchema, transformationId: IdentifierSchema });
const RetrieveSchema = z.strictObject({ binding: ReviewBindingSchema, target: ReviewRetrievalTargetSchema });
const DecisionRequestSchema = z.strictObject({ binding: ReviewBindingSchema, choice: z.enum(["approve", "reject"]) });
const ModelDecisionRequestSchema = z.strictObject({
  binding: ReviewBindingSchema,
  adviceId: z.uuid(),
  choice: z.enum(["accept", "reject"]),
});

const BASE_HEADERS = Object.freeze({
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
});

interface Asset { bytes: Uint8Array; contentType: string }

async function assets(): Promise<ReadonlyMap<string, Asset>> {
  const directory = fileURLToPath(new URL("../client/", import.meta.url));
  const result = new Map<string, Asset>();
  async function load(relative: string, route: string, contentType: string): Promise<void> {
    const path = join(directory, relative);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) {
      throw new HttpError(500, "invalid-assets", "Preview assets are missing or unsafe. Rebuild the local workspace.");
    }
    result.set(route, { bytes: await readFile(path), contentType });
  }
  await load("index.html", "/", "text/html; charset=utf-8");
  const assetDirectory = join(directory, "assets");
  const stat = await lstat(assetDirectory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new HttpError(500, "invalid-assets", "Use the ordinary locally built preview assets directory, not a redirected directory.");
  }
  const files = await readdir(assetDirectory);
  if (files.length > 32) {
    throw new HttpError(500, "invalid-assets", "The preview asset list is unexpectedly large. Rebuild the local workspace.");
  }
  for (const name of files) {
    if (!/^[A-Za-z0-9_-]+\.(?:js|css)$/.test(name)) {
      throw new HttpError(500, "invalid-assets", "Unexpected preview asset. Rebuild the local workspace.");
    }
    await load(join("assets", name), `/assets/${name}`, name.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8");
  }
  return result;
}

function securityHeaders(embedded: boolean): Record<string, string> {
  const policy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; font-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
  return {
    ...BASE_HEADERS,
    "Content-Security-Policy": embedded ? policy : `${policy}; frame-ancestors 'none'`,
    ...(embedded ? {} : { "X-Frame-Options": "DENY" }),
  };
}

function send(
  response: ServerResponse,
  status: number,
  body: Uint8Array,
  contentType: string,
  embedded: boolean,
  download = false,
): void {
  response.writeHead(status, {
    ...securityHeaders(embedded),
    "Content-Type": contentType,
    "Content-Length": body.byteLength,
    ...(download ? { "Content-Disposition": 'attachment; filename="context-content.txt"' } : {}),
  });
  response.end(body);
}

function json(response: ServerResponse, value: unknown, embedded: boolean, maxBytes = REVIEW_LIMITS.maxResponseBytes): void {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.byteLength > maxBytes) {
    throw new HttpError(413, "response-limit", "This page exceeds the bounded response limit. Request a smaller page or use the CLI for exact retrieval.");
  }
  send(response, 200, bytes, "application/json; charset=utf-8", embedded);
}

function tokenMatches(value: unknown, expected: string): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value)
    && value.length === expected.length && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

function authorize(
  request: IncomingMessage,
  origin: string,
  csrf: string,
  embedded: boolean,
  canvasCapability: string | null,
): string {
  const address = request.socket.remoteAddress;
  if (address !== "127.0.0.1" && address !== "::ffff:127.0.0.1") {
    throw new HttpError(403, "loopback-only", "Only local loopback clients are accepted.");
  }
  for (const header of [
    "host", "origin", "content-type", "x-context-overflow-csrf",
    "x-context-overflow-binding", "x-context-overflow-source-id", "x-context-overflow-file-name",
  ]) {
    if (request.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === header).length > 1) {
      throw new HttpError(400, "duplicate-header", "Duplicate security headers are not accepted.");
    }
  }
  if (request.headers.host !== origin.slice("http://".length)
    || (request.headers.origin !== undefined && request.headers.origin !== origin)
    || request.headers.forwarded !== undefined || request.headers["x-forwarded-host"] !== undefined) {
    throw new HttpError(403, "invalid-origin", "Use the exact 127.0.0.1 preview URL printed by the local CLI. Host, Origin and proxy aliases must not redirect this review.");
  }
  const target = new URL(request.url ?? "", origin);
  let route = target.pathname;
  let canvasEntry = false;
  if (embedded && route === "/") {
    const capabilities = target.searchParams.getAll("canvas");
    if (canvasCapability === null || capabilities.length !== 1 || [...target.searchParams.keys()].length !== 1
      || !tokenMatches(capabilities[0], canvasCapability)) {
      throw new HttpError(403, "invalid-canvas-capability", "Use the exact app-provided canvas URL. This embedded review address is not reusable without its local capability.");
    }
    canvasEntry = true;
  } else if (target.search !== "") {
    throw new HttpError(404, "not-found", "Unknown local preview route. No paths or query selectors are accepted.");
  }
  const site = request.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin"
    && !(request.method === "GET" && (site === "none" || canvasEntry))) {
    throw new HttpError(403, "cross-site-request", "Cross-site access to the local review is not allowed.");
  }
  if (request.method === "POST") {
    const token = request.headers["x-context-overflow-csrf"];
    if (request.headers.origin !== origin || !tokenMatches(token, csrf)) {
      throw new HttpError(403, "invalid-csrf", "The local session token or Origin is missing/stale. Reload this preview URL; no decision was accepted.");
    }
  }
  return route;
}

async function jsonBody(request: IncomingMessage): Promise<unknown> {
  if (request.headers["content-type"] !== "application/json") {
    throw new HttpError(415, "invalid-content-type", "Send a bounded application/json request.");
  }
  const length = request.headers["content-length"];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > REVIEW_LIMITS.maxRequestBytes)) {
    throw new HttpError(413, "request-limit", "The request exceeds the 8 KiB local API limit.");
  }
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) {
      throw new HttpError(400, "invalid-json", "Expected UTF-8 JSON request bytes.");
    }
    total += chunk.byteLength;
    if (total > REVIEW_LIMITS.maxRequestBytes) {
      throw new HttpError(413, "request-limit", "The request exceeds the 8 KiB local API limit.");
    }
    parts.push(chunk);
  }
  try {
    const text = decodeUtf8(Buffer.concat(parts));
    const input: unknown = JSON.parse(text);
    if (JSON.stringify(input) !== text) {
      throw new HttpError(400, "invalid-json", "Use canonical JSON.stringify encoding, without duplicate fields or trailing data.");
    }
    return input;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof SourceError) {
      throw new HttpError(400, "invalid-json", "Expected one complete, canonical UTF-8 JSON request.");
    }
    throw error;
  }
}

async function evidenceBody(request: IncomingMessage): Promise<{ binding: ReviewBinding; evidence: AddedEvidence }> {
  if (request.headers["content-type"] !== "application/octet-stream") {
    throw new HttpError(415, "invalid-content-type", "Send the selected file as bounded application/octet-stream bytes.");
  }
  const length = request.headers["content-length"];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > INTAKE_LIMITS.maxSourceBytes)) {
    throw new HttpError(413, "request-limit", "The selected evidence file exceeds the 1 MiB per-source limit.");
  }
  const sourceId = request.headers["x-context-overflow-source-id"];
  const encodedName = request.headers["x-context-overflow-file-name"];
  const encodedBinding = request.headers["x-context-overflow-binding"];
  if (typeof sourceId !== "string" || typeof encodedName !== "string" || typeof encodedBinding !== "string"
    || encodedName.length > 2_048 || encodedBinding.length > 4_096) {
    throw new HttpError(400, "invalid-request", "The evidence upload is missing its bounded source identity or current review binding.");
  }
  let name: string;
  let bindingInput: unknown;
  try {
    name = decodeURIComponent(encodedName);
    const bindingText = decodeURIComponent(encodedBinding);
    bindingInput = JSON.parse(bindingText);
    if (JSON.stringify(bindingInput) !== bindingText) {
      throw new Error("noncanonical");
    }
  } catch {
    throw new HttpError(400, "invalid-request", "The evidence upload metadata is malformed or stale.");
  }
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) {
      throw new HttpError(400, "invalid-request", "Expected raw evidence bytes.");
    }
    total += chunk.byteLength;
    if (total > INTAKE_LIMITS.maxSourceBytes) {
      throw new HttpError(413, "request-limit", "The selected evidence file exceeds the 1 MiB per-source limit.");
    }
    parts.push(chunk);
  }
  return {
    binding: ReviewBindingSchema.parse(bindingInput),
    evidence: AddedEvidenceSchema.parse({ id: sourceId, name, content: decodeUtf8(Buffer.concat(parts)) }),
  };
}

function failure(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof HttpError) {
    return { status: error.status, code: error.code, message: error.message };
  }
  if (error instanceof ContractError) {
    return { status: 400, code: "invalid-request", message: "Invalid or unexpected request fields. Use the current local preview controls or documented CLI arguments." };
  }
  if (error instanceof SourceError) {
    return { status: 400, code: "malformed-input", message: "The selected evidence must be one complete nonempty UTF-8 text file." };
  }
  if (error instanceof ReviewError) {
    return {
      status: error.code === "invalid-request" ? 400 : error.code === "unsafe-readiness" || error.code === "not-approved" ? 422 : 409,
      code: error.code, message: error.message,
    };
  }
  if (error instanceof StoreError) {
    return { status: error.code === "write-conflict" ? 409 : 422, code: error.code, message: error.message };
  }
  if (error instanceof IntegrityError || error instanceof PreparationLimitError) {
    return { status: 422, code: error.code, message: "The selected package failed integrity or preparation bounds. No content was accepted. Restore the trusted store or prepare and explicitly reopen a new case." };
  }
  return { status: 500, code: "internal-error", message: "The local preview could not complete this request. No successful decision is returned. Check the local process and reopen the review." };
}

export interface PreviewOptions {
  store: ReviewStore;
  caseHandle: string;
  port?: number;
  onError?: (code: string) => void;
  openReview?: boolean;
  embedded?: boolean;
  addEvidence?: (binding: ReviewBinding, evidence: AddedEvidence) => Promise<ValidatedReview>;
  modelReview?: {
    refresh(input: unknown): Promise<unknown>;
    decide(input: unknown, selection: unknown): Promise<unknown>;
    close(): void;
  };
}

export async function startPreview(options: PreviewOptions): Promise<{ url: string; close: () => Promise<void> }> {
  const port = z.number().int().min(0).max(65_535).parse(options.port ?? 0);
  const staticAssets = await assets();
  if (options.openReview === false) {
    await inspectReceipt(options.store, options.caseHandle);
  } else {
    await startReview(options.store, options.caseHandle);
  }
  const csrf = randomBytes(32).toString("base64url");
  const embedded = options.embedded === true;
  const canvasCapability = embedded ? randomBytes(32).toString("base64url") : null;
  let origin = "";
  let active = 0;
  let modelMutation = false;
  let modelReviewClosed = false;
  function closeModelReview(): void {
    if (modelReviewClosed) return;
    modelReviewClosed = true;
    try { options.modelReview?.close(); }
    catch { options.onError?.("model-review-close-failed"); }
  }
  const server = createServer({ maxHeaderSize: 8_192, requestTimeout: 10_000, headersTimeout: 5_000, keepAliveTimeout: 1_000 }, (request, response) => {
    async function handle(): Promise<void> {
      const route = authorize(request, origin, csrf, embedded, canvasCapability);
      if (request.method === "GET") {
        if (route === "/api/bootstrap") {
          json(response, {
            csrfToken: csrf,
            evidenceUploadEnabled: options.addEvidence !== undefined,
            ...(options.modelReview === undefined ? {} : { modelReviewEnabled: true }),
          }, embedded);
          return;
        }
        const asset = staticAssets.get(route);
        if (asset === undefined) {
          throw new HttpError(404, "not-found", "Unknown local preview route. No paths or query selectors are accepted.");
        }
        send(response, 200, asset.bytes, asset.contentType, embedded);
        return;
      }
      if (request.method !== "POST") {
        throw new HttpError(405, "method-not-allowed", "Use GET only for static assets/bootstrap and POST for the local review API.");
      }
      if (modelMutation || (route === "/api/model-decision" && active > 0)) {
        throw new HttpError(409, "busy", "A review operation is in progress. Wait before another decision.");
      }
      const ownsModelMutation = route === "/api/model-decision";
      if (active >= 4) {
        throw new HttpError(429, "busy", "The local validator is busy. Wait for the current action, then retry.");
      }
      active += 1;
      if (ownsModelMutation) modelMutation = true;
      try {
        if (route === "/api/model-review" || route === "/api/model-decision") {
          const controller = options.modelReview;
          if (controller === undefined) {
            throw new HttpError(404, "not-found", "Model review is not configured for this preview.");
          }
          const input = await jsonBody(request);
          // Strict envelopes never accept a prompt, model ID, or caller-supplied advice.
          const parsed = (route === "/api/model-review" ? BindingRequestSchema : ModelDecisionRequestSchema).safeParse(input);
          if (!parsed.success) {
            throw new HttpError(400, "invalid-request", "Invalid model review request. Refresh the current review before retrying.");
          }
          let result: unknown;
          try {
            if (route === "/api/model-decision") {
              const { binding, adviceId, choice } = ModelDecisionRequestSchema.parse(input);
              result = await controller.decide({ binding }, { adviceId, choice });
            } else {
              result = await controller.refresh(parsed.data);
            }
          } catch (error) {
            throw new HttpError(failure(error).status, "model-review-failed", "Model review could not complete. Refresh before retrying; no successful model change is confirmed.");
          }
          // The complete bounded host roster (10,000 IDs + labels) is not a
          // receipt page. Do not silently drop models at the receipt page limit.
          json(response, result, embedded, 48 * 1024 * 1024);
          return;
        }
        if (route === "/api/evidence") {
          if (options.addEvidence === undefined) {
            throw new HttpError(404, "not-found", "This preview was not opened with local evidence addition enabled.");
          }
          const { binding, evidence } = await evidenceBody(request);
          const before = await inspectReceipt(options.store, options.caseHandle);
          const after = createReceiptSummary(await options.addEvidence(binding, evidence));
          json(response, {
            receipt: after,
            delta: compareSufficiency(before.gate.sufficiency, after.gate.sufficiency),
          }, embedded);
          return;
        }
        const input = await jsonBody(request);
        if (route === "/api/receipt") {
          EmptySchema.parse(input);
          json(response, await inspectReceipt(options.store, options.caseHandle), embedded);
        } else if (route === "/api/page") {
          const parsed = PageSchema.parse(input);
          json(response, await receiptPage(options.store, options.caseHandle, parsed.binding, parsed.request), embedded);
        } else if (route === "/api/text") {
          const parsed = TextSchema.parse(input);
          json(response, await reviewText(options.store, options.caseHandle, parsed.binding, parsed.request), embedded);
        } else if (route === "/api/restore") {
          const parsed = RestoreSchema.parse(input);
          json(response, createReceiptSummary(await restoreReview(options.store, options.caseHandle, parsed.binding, parsed.transformationId)), embedded);
        } else if (route === "/api/reprepare") {
          const parsed = BindingRequestSchema.parse(input);
          json(response, createReceiptSummary(await reprepareReview(options.store, options.caseHandle, parsed.binding)), embedded);
        } else if (route === "/api/reopen") {
          EmptySchema.parse(input);
          json(response, createReceiptSummary(await startReview(options.store, options.caseHandle)), embedded);
        } else if (route === "/api/decision") {
          const parsed = DecisionRequestSchema.parse(input);
          json(response, createReceiptSummary(await recordUserDecision(options.store, options.caseHandle, parsed.binding, parsed.choice)), embedded);
        } else if (route === "/api/retrieve") {
          const parsed = RetrieveSchema.parse(input);
          const bytes = await retrieveReviewContent(options.store, options.caseHandle, parsed.binding, parsed.target);
          send(response, 200, bytes, "application/octet-stream", embedded, true);
        } else {
          throw new HttpError(404, "not-found", "Unknown local preview route. This server has no agent invocation endpoint.");
        }
      } finally {
        active -= 1;
        if (ownsModelMutation) modelMutation = false;
      }
    }
    void handle().catch((error: unknown) => {
      const details = failure(error);
      options.onError?.(details.code);
      request.resume();
      if (!response.destroyed && !response.writableEnded) {
        send(response, details.status, Buffer.from(JSON.stringify({ error: { code: details.code, message: details.message } })), "application/json; charset=utf-8", embedded);
      }
    });
  });
  server.once("close", closeModelReview);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new HttpError(500, "listen-failed", "The local loopback listener has no usable address."));
        return;
      }
      origin = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
  return {
    url: canvasCapability === null ? origin : `${origin}/?canvas=${canvasCapability}`,
    close: () => new Promise<void>((resolve, reject) => {
      // Abort pending model metadata before waiting for HTTP connections to drain.
      closeModelReview();
      server.close((error) => error === undefined ? resolve() : reject(error));
      server.closeIdleConnections();
    }),
  };
}
