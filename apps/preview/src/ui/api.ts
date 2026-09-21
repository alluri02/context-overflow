import type {
  LedgerRow, PageRequest, ReceiptPage, ReceiptSummary, ReviewBinding,
  ReviewRetrievalTarget, TextPage, TextRequest,
} from "@context-overflow/review";
import {
  EvidenceCoverageDeltaSchema, EvidenceCoverageReceiptSchema,
} from "@context-overflow/review/evidence-coverage-v2-receipt";
import { PipelineFactsSummarySchema } from "@context-overflow/review/pipeline-facts-schema";
import { EvidenceGateSchema } from "@context-overflow/core/gate";
import { EvidenceCoverageGateV2Schema } from "@context-overflow/core";
import type { EvidenceCoverageDelta } from "@context-overflow/review";

type JsonRecord = Record<string, unknown>;
type JsonRoute = "/api/receipt" | "/api/page" | "/api/text" | "/api/retrieve"
  | "/api/restore" | "/api/reprepare" | "/api/reopen" | "/api/decision";

const JSON_LIMIT = 256 * 1024;
const encoder = new TextEncoder();
const warningCodes = [
  "malformed-input", "truncated-input", "conflicting-evidence",
  "missing-evidence", "ambiguous-input", "integrity-failure",
];
const pipelineDetectorIds = [
  "CQ-01", "CQ-02", "CQ-04", "CQ-05", "CQ-03", "CQ-06", "CQ-07", "legacy-conflict",
];

export class ReceiptError extends Error {
  override readonly name = "ReceiptError";
  readonly code: string;
  readonly stale: boolean;

  constructor(code: string, message: string, stale = false) {
    super(message);
    this.code = code;
    this.stale = stale;
  }
}

export function invalidResponse(): ReceiptError {
  return new ReceiptError("invalid-response", "The local server returned an incomplete or inconsistent receipt. Refresh to validate the current review; do not rely on the previous snapshot.");
}

export function asReceiptError(error: unknown): ReceiptError {
  return error instanceof ReceiptError ? error : new ReceiptError(
    "connection-failed",
    "The local request did not complete. Keep the preview process running, then refresh the receipt. A decision may have changed on disk; its previous status is no longer trusted.",
  );
}

function record(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.isWellFormed();
}

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function identifier(value: unknown): value is string {
  return text(value) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
}

function hash(value: unknown): value is string {
  return text(value) && /^sha256:[0-9a-f]{64}$/.test(value);
}

function handle(value: unknown): value is string {
  return text(value) && /^blob:sha256:[0-9a-f]{64}$/.test(value);
}

function uuid(value: unknown): value is string {
  return text(value) && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

function evidenceId(value: unknown): value is string {
  return text(value) && value.length <= 512
    && /^evidence:[A-Za-z0-9][A-Za-z0-9._-]*:\d+:\d+:[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

function arrayOf(value: unknown, check: (item: unknown) => boolean): value is unknown[] {
  return Array.isArray(value) && value.every(check);
}

function assert(valid: unknown): asserts valid {
  if (!valid) throw invalidResponse();
}

function offsetRange(value: unknown): boolean {
  return record(value) && integer(value.start) && integer(value.end) && value.end >= value.start;
}

function sourceRange(value: unknown): boolean {
  return record(value) && offsetRange(value.utf16) && offsetRange(value.utf8);
}

function sourceReference(value: unknown): boolean {
  return record(value) && identifier(value.artifactId) && sourceRange(value.range);
}

function epoch(value: unknown): boolean {
  return record(value) && integer(value.revision)
    && (value.revision === 0 ? value.digest === null : hash(value.digest));
}

function validPipelineIdentity(value: unknown): boolean {
  if (!record(value) || !record(value.assessment) || !record(value.projection)
    || !record(value.policy) || !Array.isArray(value.sources) || !record(value.classification)) return false;
  const assessment = value.assessment;
  const projection = value.projection;
  const policy = value.policy;
  const classification = value.classification;
  const validClassification = "label" in classification
    ? (classification.label === "ci_failure" || classification.label === "bug_fix")
      && classification.routing === (classification.label === "ci_failure" ? "ci-failure" : "bug-fix")
      && classification.classifierVersion === "binary-workflow-rules-v2"
    : (classification.workflow === null
      || classification.workflow === "unit-test-failure"
      || classification.workflow === "ci-failure"
      || classification.workflow === "runtime-failure")
      && text(classification.classifierVersion);
  const evidenceCoverage = value.evidenceCoverage;
  const validEvidenceCoverage = evidenceCoverage === undefined
    || (record(evidenceCoverage)
      && handle(evidenceCoverage.handle)
      && hash(evidenceCoverage.digest)
      && evidenceCoverage.schemaVersion === 2
      && hash(evidenceCoverage.reportDigest)
      && hash(evidenceCoverage.deliveryDigest));
  return handle(assessment.handle) && hash(assessment.digest) && assessment.schemaVersion === 1
    && hash(projection.digest) && projection.schemaVersion === 1
    && ["automatic-conversation", "configured-handoff", "manual"].includes(String(projection.kind))
    && validClassification
    && text(policy.classifierVersion) && text(policy.analysisVersion) && text(policy.reductionPolicyVersion)
    && (value.task === null || hash(value.task))
    && value.sources.every((source) => record(source) && identifier(source.sourceId) && hash(source.hash))
    && validEvidenceCoverage;
}

function validBinding(value: unknown): value is ReviewBinding {
  if (!record(value) || !handle(value.anchorCaseHandle) || !handle(value.caseHandle)
    || !uuid(value.generation) || !integer(value.revision) || value.revision < 1
    || !hash(value.packageDigest) || !hash(value.payloadDigest)
    || !epoch(value.anchorPreparation) || !epoch(value.casePreparation)) return false;
  if (!Object.prototype.hasOwnProperty.call(value, "schemaVersion")) return true;
  return value.schemaVersion === 2 && validPipelineIdentity(value.pipeline);
}

export function bindingKey(binding: ReviewBinding): string {
  return JSON.stringify([
    binding.anchorCaseHandle, binding.caseHandle, binding.generation, binding.revision,
    binding.packageDigest, binding.payloadDigest,
    binding.anchorPreparation.revision, binding.anchorPreparation.digest,
    binding.casePreparation.revision, binding.casePreparation.digest,
  ]);
}

function tokenizer(value: unknown): boolean {
  return record(value) && text(value.name) && text(value.version) && text(value.modelFamily)
    && (value.method === "estimate" || value.method === "exact")
    && arrayOf(value.limitations, text)
    && (value.method !== "estimate" || value.limitations.length > 0);
}

function tokenCount(value: unknown): value is JsonRecord & { count: number } {
  return record(value) && integer(value.count) && tokenizer(value.tokenizer);
}

function tokenChange(value: unknown): boolean {
  return record(value) && tokenCount(value.before) && tokenCount(value.after)
    && value.delta === value.after.count - value.before.count;
}

function byteCounts(value: unknown): boolean {
  return record(value) && integer(value.utf8Bytes) && integer(value.utf16Units);
}

function sourceSummary(value: unknown): boolean {
  return record(value) && identifier(value.id) && text(value.name)
    && text(value.type) && [
      "unknown", "test-output", "build-output", "stack-trace", "log", "source",
      "diff", "issue", "chat",
    ].includes(value.type)
    && hash(value.hash) && value.handle === `blob:${value.hash}`
    && byteCounts(value) && integer(value.evidenceCount) && integer(value.omissionCount);
}

function validPipelineSummary(value: unknown): value is NonNullable<ReceiptSummary["pipeline"]> {
  if (!record(value) || !record(value.projection)
    || !hash(value.projection.textHash) || !text(value.projection.text)) return false;
  const parsed = PipelineFactsSummarySchema.safeParse({
    ...value,
    projection: {
      digest: value.projection.textHash,
      schemaVersion: 1,
      kind: value.projection.kind,
      policyVersion: value.projection.policyVersion,
    },
  });
  if (!parsed.success) return false;
  const evaluations = parsed.data.cq.evaluations.map(({ detectorId }) => detectorId);
  return JSON.stringify(evaluations) === JSON.stringify(pipelineDetectorIds)
    && parsed.data.cq.findings.every(({ category }) => category === "gap" || category === "conflict");
}

function pipelineMatchesBinding(summary: unknown, binding: unknown): boolean {
  if (!record(summary) || !record(summary.assessment) || !record(summary.projection)
    || !record(summary.classification) || !record(summary.policy)
    || !record(binding) || binding.schemaVersion !== 2 || !record(binding.pipeline)
    || !validPipelineIdentity(binding.pipeline)) return false;
  const identity = binding.pipeline;
  const assessment = summary.assessment;
  const projection = summary.projection;
  const classification = summary.classification;
  const policy = summary.policy;
  const identityAssessment = identity.assessment as JsonRecord;
  const identityProjection = identity.projection as JsonRecord;
  const identityPolicy = identity.policy as JsonRecord;
  const reductionPolicy = policy.reductionPolicy as JsonRecord;
  const boundClassification = identity.classification;
  const boundEvidenceCoverage = identity.evidenceCoverage;
  if (!record(boundClassification) || !("label" in boundClassification)) return false;
  return assessment.handle === identityAssessment.handle
    && assessment.digest === identityAssessment.digest
    && assessment.schemaVersion === identityAssessment.schemaVersion
    && projection.textHash === identityProjection.digest
    && projection.kind === identityProjection.kind
    && classification.label === boundClassification.label
    && classification.routing === boundClassification.routing
    && classification.classifierVersion === boundClassification.classifierVersion
    && policy.classifierVersion === identityPolicy.classifierVersion
    && policy.analysisVersion === identityPolicy.analysisVersion
    && reductionPolicy.version === identityPolicy.reductionPolicyVersion
    && record(boundEvidenceCoverage)
    && record(summary.evidenceCoverage)
    && summary.evidenceCoverage.reportDigest === boundEvidenceCoverage.reportDigest
    && record(summary.delivery)
    && summary.delivery.digest === boundEvidenceCoverage.deliveryDigest;
}

function assertSummaryShape(value: unknown): asserts value is ReceiptSummary {
  assert(record(value) && value.kind === "local-context-receipt"
    && (value.schemaVersion === 1 || value.schemaVersion === 2));
  assert(validBinding(value.binding) && identifier(value.packageId) && text(value.summary));
  if (value.schemaVersion === 1) {
    assert(EvidenceGateSchema.safeParse(value.gate).success);
    assert(value.pipeline === undefined && value.evidenceCoverage === undefined);
    assert(!record(value.binding) || !Object.prototype.hasOwnProperty.call(value.binding, "schemaVersion"));
  } else {
    assert(EvidenceCoverageGateV2Schema.safeParse(value.gate).success);
    assert(EvidenceCoverageReceiptSchema.safeParse(value.evidenceCoverage).success);
    assert(validPipelineSummary(value.pipeline) && pipelineMatchesBinding(value.pipeline, value.binding));
    const pipeline = value.pipeline as NonNullable<ReceiptSummary["pipeline"]>;
    const evidenceCoverage = EvidenceCoverageReceiptSchema.parse(value.evidenceCoverage);
    const gate = EvidenceCoverageGateV2Schema.parse(value.gate);
    assert(pipeline.evidenceCoverage.reportDigest === evidenceCoverage.reportDigest
      && pipeline.gate.reportDigest === evidenceCoverage.reportDigest
      && gate.reportDigest === evidenceCoverage.reportDigest);
  }
  assert(["pending", "approved", "rejected"].includes(String(value.status)));
  assert(record(value.readiness));
  assert(value.readiness.status === "ready"
    || (["unvalidated", "needs-evidence", "blocked"].includes(String(value.readiness.status))
      && arrayOf(value.readiness.reasons, text) && value.readiness.reasons.length > 0));
  assert(tokenChange(value.tokenChange) && byteCounts(value.original) && byteCounts(value.prepared));
  assert(record(value.counts));
  const counts = value.counts;
  assert([
    "sources", "evidence", "visibleEvidence", "storedEvidence", "transformations",
    "warnings", "mappings", "retrieval", "restorations",
  ].every((key) => integer(counts[key])));
  assert(record(value.warningCounts)
    && Object.entries(value.warningCounts).every(([code, count]) => warningCodes.includes(code) && integer(count)));
  assert(arrayOf(value.sources, sourceSummary) && value.sources.length <= 32);
  if (value.status === "approved") {
    assert(value.readiness.status === "ready"
      && record(value.decision) && uuid(value.decision.id) && text(value.decision.issuedAt)
      && Number.isFinite(Date.parse(value.decision.issuedAt))
      && value.decision.reviewedRevision === value.binding.revision - 2);
  } else {
    assert(value.decision === null);
  }
}

export function parseSummary(value: unknown): ReceiptSummary {
  assertSummaryShape(value);
  const summary = value;
  assert(summary.counts.sources === summary.sources.length
    && new Set(summary.sources.map((source) => source.id)).size === summary.sources.length
    && summary.counts.visibleEvidence + summary.counts.storedEvidence === summary.counts.evidence
    && Object.values(summary.warningCounts).reduce((sum, count) => sum + count, 0) === summary.counts.warnings
    && summary.sources.reduce((sum, source) => sum + source.utf8Bytes, 0) === summary.original.utf8Bytes
    && summary.sources.reduce((sum, source) => sum + source.utf16Units, 0) === summary.original.utf16Units);
  // The browser never receives source text, so it cannot rederive coverage. It independently
  // checks that the served gate is internally consistent with the receipt it is displayed beside.
  if (summary.schemaVersion === 1) {
    const gate = EvidenceGateSchema.parse(summary.gate);
    assert(gate.statement === gate.sufficiency.statement
      && gate.inputs.readiness === summary.readiness.status
      && gate.inputs.sourceCount === summary.sources.length
      && gate.inputs.evidenceCount === summary.counts.evidence
      && gate.inputs.estimatedContextTokens === summary.tokenChange.after.count
      && gate.inputs.unknownSources === summary.sources.filter((source) => source.type === "unknown").length
      && gate.inputs.codeOrDiffSources === summary.sources.filter((source) => source.type === "source" || source.type === "diff").length
      && (gate.decision === "gather-more-evidence"
        || (gate.inputs.integrity === "validated" && gate.inputs.readiness === "ready"
          && gate.inputs.unknownSources === 0 && gate.sufficiency.verdict === "sufficient")));
  } else {
    const gate = EvidenceCoverageGateV2Schema.parse(summary.gate);
    const coverage = EvidenceCoverageReceiptSchema.parse(summary.evidenceCoverage);
    assert(gate.requestedAction === "read"
      && gate.reportDigest === coverage.reportDigest
      && coverage.identity.caseHandle === summary.binding.caseHandle
      && coverage.identity.packageId === summary.packageId
      && coverage.identity.packageDigest === summary.binding.packageDigest
      && coverage.identity.payloadDigest === summary.binding.payloadDigest
      && coverage.identity.preparationRevision === summary.binding.casePreparation.revision
      && coverage.identity.preparationDigest === summary.binding.casePreparation.digest);
  }
  return summary;
}

function validRow(value: unknown, section: PageRequest["section"]): value is LedgerRow {
  if (!record(value)) return false;
  switch (section) {
    case "evidence":
      return evidenceId(value.id) && identifier(value.artifactId) && sourceRange(value.range)
        && text(value.category) && [
          "error-message", "exception-type", "stack-frame", "failing-test", "path", "line-number",
          "timestamp", "identifier", "version", "command", "code", "diff",
        ].includes(value.category) && typeof value.confidence === "number"
        && value.confidence >= 0 && value.confidence <= 1 && text(value.protectionReason)
        && hash(value.hash) && integer(value.contentUtf16Length)
        && record(value.coverage) && value.coverage.evidenceId === value.id
        && record(value.coverage.storage) && handle(value.coverage.storage.handle)
        && sourceRange(value.coverage.storage.range)
        && (value.coverage.outputRange === null || sourceRange(value.coverage.outputRange))
        && record(value.ranking) && value.ranking.evidenceId === value.id
        && integer(value.ranking.priority) && value.ranking.priority <= 100 && text(value.ranking.reason);
    case "transformations":
      return identifier(value.id) && text(value.operation)
        && ["collapse-repetition", "fold-success", "reduce-boilerplate"].includes(value.operation)
        && arrayOf(value.affectedRanges, sourceReference) && value.affectedRanges.length > 0
        && tokenChange(value.tokenChange) && handle(value.retrievalHandle) && text(value.reason)
        && (value.operation !== "collapse-repetition" || (integer(value.occurrenceCount) && value.occurrenceCount >= 2));
    case "warnings":
      return text(value.code) && warningCodes.includes(value.code) && text(value.severity)
        && ["info", "warning", "error"].includes(value.severity)
        && text(value.message) && arrayOf(value.sources, sourceReference);
    case "mappings":
      return sourceReference(value.source) && sourceRange(value.outputRange)
        && (value.kind === "retained" || (value.kind === "omitted"
          && identifier(value.transformationId) && handle(value.retrievalHandle)));
    case "retrieval":
      return hash(value.hash) && value.handle === `blob:${value.hash}` && integer(value.byteLength)
        && integer(value.sourceOccurrences) && integer(value.evidenceOccurrences);
    case "restorations":
      return handle(value.fromCaseHandle) && identifier(value.transformationId)
        && sourceReference(value.source) && handle(value.retrievalHandle);
  }
}

function assertPageShape(value: unknown, binding: ReviewBinding, request: PageRequest): asserts value is ReceiptPage {
  assert(record(value) && validBinding(value.binding));
  assert(bindingKey(value.binding) === bindingKey(binding));
  assert(value.section === request.section && value.offset === request.offset
    && integer(value.total) && value.total <= 65_536
    && arrayOf(value.items, (row) => validRow(row, request.section)) && value.items.length <= request.limit);
  const end = request.offset + value.items.length;
  assert(end <= value.total && (end === value.total
    ? value.nextOffset === null
    : value.items.length > 0 && value.nextOffset === end));
}

export function parsePage(value: unknown, binding: ReviewBinding, request: PageRequest): ReceiptPage {
  assertPageShape(value, binding, request);
  return value;
}

function assertTextShape(value: unknown, binding: ReviewBinding, request: TextRequest): asserts value is TextPage {
  assert(record(value) && validBinding(value.binding));
  assert(bindingKey(value.binding) === bindingKey(binding));
  assert(value.view === request.view && text(value.text) && value.text.length <= request.limit
    && sourceRange(value.range) && integer(value.totalUtf16) && integer(value.totalUtf8) && hash(value.hash));
}

export function parseText(value: unknown, binding: ReviewBinding, request: TextRequest): TextPage {
  assertTextShape(value, binding, request);
  const page = value;
  assert(page.range.utf16.start === request.offset
    && page.range.utf16.end - page.range.utf16.start === page.text.length
    && page.range.utf8.end - page.range.utf8.start === encoder.encode(page.text).byteLength
    && page.range.utf16.end <= page.totalUtf16 && page.range.utf8.end <= page.totalUtf8
    && (request.offset !== 0 || page.range.utf8.start === 0));
  assert(page.range.utf16.end === page.totalUtf16
    ? page.nextOffset === null
    : page.nextOffset === page.range.utf16.end && page.nextOffset > request.offset);
  if (request.view === "prepared" && request.sourceId === undefined) {
    assert(page.hash === binding.payloadDigest);
  }
  return page;
}

export function assertDecisionTransition(next: ReceiptSummary, binding: ReviewBinding, choice: "approve" | "reject"): void {
  assert(next.status === (choice === "approve" ? "approved" : "rejected")
    && next.binding.revision === binding.revision + 2
    && bindingKey({ ...next.binding, revision: binding.revision }) === bindingKey(binding));
}

async function readBytes(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  if (!reader) throw invalidResponse();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new ReceiptError("response-too-large", "This response exceeds the local content limit. Refresh and retry a bounded page or selected download; no partial result was accepted.");
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    throw invalidResponse();
  }
  const bytes = await readBytes(response, JSON_LIMIT);
  try {
    const result: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return result;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) {
      throw invalidResponse();
    }
    throw error;
  }
}

function httpError(status: number, body: unknown): ReceiptError {
  const suppliedCode = record(body) && record(body.error) && text(body.error.code)
    && /^[a-z0-9-]{1,80}$/.test(body.error.code) ? body.error.code : `http-${status}`;
  if (status === 409) {
    return new ReceiptError(suppliedCode, "This review changed in another tab or process. The old snapshot is no longer actionable. Refresh to inspect the current review, or explicitly reopen it.", true);
  }
  const messages: Record<number, string> = {
    400: "The local server could not accept this request. Refresh to load valid source and occurrence selectors; no partial receipt was accepted.",
    403: "The local request was refused. Refresh to renew the browser token, using the original 127.0.0.1 preview address.",
    404: "No current review or selected item is available. Refresh first; if the review is missing, explicitly start / reopen it.",
    413: "This request or response exceeds a local safety limit. Refresh and inspect a smaller page; the interface will not display a truncated receipt.",
    422: "The review could not be validated or is not ready for this decision. Refresh to inspect readiness. Reopen only after any preparation or integrity issue has been resolved.",
    429: "The local server is busy or rate-limiting requests. Wait a moment, then refresh the receipt before continuing.",
    500: "The local server could not complete the operation. Check the preview process, then refresh. No previous decision is assumed to remain valid.",
  };
  return new ReceiptError(suppliedCode, messages[status] ?? "The local request failed. Refresh the current receipt before taking another action.");
}

async function request(route: JsonRoute | "/api/bootstrap", signal: AbortSignal, csrf?: string, body?: unknown): Promise<Response> {
  if (window.location.hostname !== "127.0.0.1" || !["http:", "https:"].includes(window.location.protocol)) {
    throw new ReceiptError("unsafe-origin", "Open the 127.0.0.1 address printed by the local preview command. No API request is sent from other hosts.");
  }
  const serialized = body === undefined ? undefined : JSON.stringify(body);
  if (serialized !== undefined && (encoder.encode(serialized).byteLength > 8_192 || !csrf)) {
    throw new ReceiptError("invalid-request", "This request is missing a browser token or exceeds the local request limit. Refresh the receipt before retrying.");
  }
  const headers: Record<string, string> = { Accept: route === "/api/retrieve" ? "application/octet-stream" : "application/json" };
  if (serialized !== undefined && csrf !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["X-Context-Overflow-CSRF"] = csrf;
  }
  const response = await fetch(route, {
    method: serialized === undefined ? "GET" : "POST",
    ...(serialized === undefined ? {} : { body: serialized }),
    headers,
    cache: "no-store",
    referrerPolicy: "no-referrer",
    credentials: "omit",
    mode: "same-origin",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (!response.ok) {
    let errorBody: unknown;
    try {
      errorBody = await readJson(response);
    } catch (error) {
      if (error instanceof ReceiptError) {
        throw httpError(response.status, null);
      }
      throw error;
    }
    throw httpError(response.status, errorBody);
  }
  return response;
}

export async function bootstrap(signal: AbortSignal): Promise<{ csrfToken: string; evidenceUploadEnabled: boolean }> {
  const value = await readJson(await request("/api/bootstrap", signal));
  assert(record(value) && text(value.csrfToken) && value.csrfToken.length > 0 && value.csrfToken.length <= 512
    && typeof value.evidenceUploadEnabled === "boolean");
  return { csrfToken: value.csrfToken, evidenceUploadEnabled: value.evidenceUploadEnabled };
}

export async function postJson(route: Exclude<JsonRoute, "/api/retrieve">, body: unknown, csrf: string, signal: AbortSignal): Promise<unknown> {
  return readJson(await request(route, signal, csrf, body));
}

export async function retrieve(binding: ReviewBinding, target: ReviewRetrievalTarget, csrf: string, signal: AbortSignal): Promise<Blob> {
  const response = await request("/api/retrieve", signal, csrf, { binding, target });
  if (!response.headers.get("Content-Type")?.toLowerCase().startsWith("application/octet-stream")) throw invalidResponse();
  return new Blob([await readBytes(response, 1024 * 1024)], { type: "application/octet-stream" });
}

export interface EvidenceAddition {
  receipt: ReceiptSummary;
  delta: EvidenceCoverageDelta;
}

export function parseEvidenceAddition(value: unknown): EvidenceAddition {
  assert(record(value));
  const receipt = parseSummary(value.receipt);
  const delta = EvidenceCoverageDeltaSchema.parse(value.delta);
  const score = receipt.schemaVersion === 1
    ? receipt.gate.sufficiency.percent
    : receipt.evidenceCoverage.coverage;
  assert(delta.after === score);
  return { receipt, delta };
}

export async function uploadEvidence(
  binding: ReviewBinding,
  sourceId: string,
  file: File,
  csrf: string,
  signal: AbortSignal,
): Promise<unknown> {
  if (!identifier(sourceId) || file.size < 1 || file.size > 1024 * 1024 || !file.name || file.name.length > 512) {
    throw new ReceiptError("invalid-request", "Choose one nonempty UTF-8 text file up to 1 MiB and a distinct 1-128 character source ID.");
  }
  const encodedBinding = encodeURIComponent(JSON.stringify(binding));
  const encodedName = encodeURIComponent(file.name);
  if (encodedBinding.length > 4_096 || encodedName.length > 2_048) throw invalidResponse();
  const response = await fetch("/api/evidence", {
    method: "POST",
    body: file,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/octet-stream",
      "X-Context-Overflow-CSRF": csrf,
      "X-Context-Overflow-Binding": encodedBinding,
      "X-Context-Overflow-Source-Id": sourceId,
      "X-Context-Overflow-File-Name": encodedName,
    },
    cache: "no-store",
    referrerPolicy: "no-referrer",
    credentials: "omit",
    mode: "same-origin",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  });
  if (!response.ok) {
    let errorBody: unknown;
    try {
      errorBody = await readJson(response);
    } catch (error) {
      if (error instanceof ReceiptError) throw httpError(response.status, null);
      throw error;
    }
    throw httpError(response.status, errorBody);
  }
  return readJson(response);
}
