import { constants } from "node:fs";
import { open, opendir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { LocalFileScope, ScopeError, isWithin } from "@context-overflow/intake";
import { AUDIT_LIMITS, AuditError, AuditEventSchema, AuditManifestSchema } from "./contracts.js";
import type { AuditEvent, AuditManifest } from "./contracts.js";
import type { AuditIssue } from "./dashboard.js";

export interface AuditSessionRecords {
  id: string;
  manifest: AuditManifest | null;
  events: AuditEvent[];
  issues: AuditIssue[];
  totalRecords: number;
  validRecords: number;
  duplicateEvents: number;
  excludedWorkflowIds: string[];
  excludeAllWorkflows: boolean;
}

export interface AuditDataset {
  sessions: AuditSessionRecords[];
  issues: AuditIssue[];
  observedAt: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FILE_ERRORS = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "EINVAL", "EIO", "EBUSY", "EMFILE", "ENFILE", "ENAMETOOLONG"]);
const ISSUE_MESSAGES = {
  "invalid-manifest": "A session manifest does not satisfy the versioned audit contract.",
  "invalid-event": "A producer stream contains an invalid event and has been excluded.",
  "unsupported-version": "This recording uses an unsupported schema version and has been excluded.",
  "unsafe-path": "A redirected, replaced, or non-regular audit path was refused.",
  "read-failed": "An expected audit file could not be read. Recording coverage is incomplete.",
  "limit-exceeded": "A recording exceeded an explicit reader limit and has been excluded.",
  "unexpected-entry": "An entry outside the declared session-file layout was not read.",
  "truncated-tail": "A final record is unfinished. Complete earlier records remain visible.",
  "stream-unclosed": "A producer has no observed stop; it may still be recording or may have been interrupted.",
  "sequence-gap": "A producer stream has a missing or conflicting sequence position and has been excluded.",
  "identity-mismatch": "An event or manifest does not belong to its containing session and producer.",
  "conflicting-event": "The same event identity has different logical content. Its workflows have been excluded.",
  "audit-gap": "The producer reported missing audit events. These metrics reflect only observed records.",
  "missing-streams": "This session contains no producer streams; its activity is unavailable.",
} as const;
type ReaderIssueCode = keyof typeof ISSUE_MESSAGES;

export function auditIssue(code: ReaderIssueCode, sessionId: string | null, severity: "warning" | "error" = "error", workflowId: string | null = null): AuditIssue {
  return { code, sessionId, workflowId, severity, message: ISSUE_MESSAGES[code] };
}

function knownReadError(error: unknown): ReaderIssueCode | null {
  if (error instanceof ScopeError) return "unsafe-path";
  if (error instanceof AuditError) return error.code === "audit-limit" ? "limit-exceeded"
    : error.code === "unsafe-audit-path" ? "unsafe-path" : "invalid-event";
  if (error instanceof Error && "code" in error && typeof error.code === "string" && FILE_ERRORS.has(error.code)) return "read-failed";
  return null;
}

async function childScope(parent: LocalFileScope, name: string): Promise<LocalFileScope> {
  await parent.check();
  const scope = await LocalFileScope.open(join(parent.directory, name));
  if (!isWithin(parent.directory, scope.directory) || parent.directory === scope.directory) throw new ScopeError();
  await parent.check();
  return scope;
}

async function entries(scope: LocalFileScope, limit: number) {
  await scope.check();
  const result = [];
  for await (const entry of await opendir(scope.directory)) {
    if (result.length >= limit) throw new AuditError("audit-limit", "The selected audit directory exceeds its bounded entry limit.");
    result.push(entry);
  }
  await scope.check();
  return result.sort((left, right) => left.name.localeCompare(right.name));
}

interface ReadBudget { bytes: number; events: number }

async function readBounded(scope: LocalFileScope, name: string, limit: number, budget: ReadBudget): Promise<string> {
  const selected = await scope.file(name);
  const file = await open(selected.path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.dev !== selected.stat.dev || before.ino !== selected.stat.ino) throw new ScopeError();
    const size = Number(before.size);
    if (size > limit || budget.bytes + size > AUDIT_LIMITS.maxRootBytes) {
      throw new AuditError("audit-limit", "The selected audit data exceeds the bounded read budget.");
    }
    budget.bytes += size;
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const result = await file.read(bytes, offset, size - offset, offset);
      if (result.bytesRead === 0) throw new AuditError("invalid-audit", "An audit file shrank while it was read.");
      offset += result.bytesRead;
    }
    const after = await file.stat({ bigint: true });
    const current = await scope.file(name);
    if (after.dev !== before.dev || after.ino !== before.ino || current.stat.dev !== before.dev || current.stat.ino !== before.ino
      || after.size < before.size || (after.size === before.size && after.mtimeNs !== before.mtimeNs)) throw new ScopeError();
    // An active append may extend the file; this read uses only its original prefix.
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      throw new AuditError("invalid-audit", "Audit metadata must be complete UTF-8.", { cause: error });
    }
  } finally {
    await file.close();
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new AuditError("invalid-audit", "Audit metadata must be valid JSON.", { cause: error });
  }
}

function unsupportedVersion(value: unknown): boolean {
  return typeof value === "object" && value !== null && "schemaVersion" in value && value.schemaVersion !== 1;
}

export function logicalEvent(event: AuditEvent): unknown {
  const { producerInstanceId: _producer, sequence: _sequence, recordedAt: _recorded, ...logical } = event;
  return logical;
}

interface StreamResult { events: AuditEvent[]; issues: AuditIssue[]; total: number }

export function parseAuditStream(text: string, sessionId: string, producerId: string): StreamResult {
  const events: AuditEvent[] = [];
  const issues: AuditIssue[] = [];
  const lines = text.split("\n");
  const tail = lines.pop();
  if (tail !== "") issues.push(auditIssue("truncated-tail", sessionId, "warning"));
  if (lines.length > AUDIT_LIMITS.maxEventsPerSession) {
    return { events: [], issues: [auditIssue("limit-exceeded", sessionId)], total: lines.length };
  }
  let type: AuditEvent["producer"] | null = null;
  for (const [index, raw] of lines.entries()) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (Buffer.byteLength(line) > AUDIT_LIMITS.maxEventBytes) {
      return { events: [], issues: [auditIssue("limit-exceeded", sessionId)], total: lines.length };
    }
    let value: unknown;
    try {
      value = parseJson(line);
    } catch (error) {
      if (!(error instanceof AuditError)) throw error;
      return { events: [], issues: [auditIssue("invalid-event", sessionId)], total: lines.length };
    }
    if (unsupportedVersion(value)) {
      return { events: [], issues: [auditIssue("unsupported-version", sessionId)], total: lines.length };
    }
    const parsed = AuditEventSchema.safeParse(value);
    if (!parsed.success) return { events: [], issues: [auditIssue("invalid-event", sessionId)], total: lines.length };
    const event = parsed.data;
    type ??= event.producer;
    if (event.auditSessionId !== sessionId || event.producerInstanceId !== producerId || event.producer !== type) {
      return { events: [], issues: [auditIssue("identity-mismatch", sessionId)], total: lines.length };
    }
    if (event.sequence !== index + 1 || (index === 0 && event.eventType !== "producer.started")
      || (index > 0 && event.eventType === "producer.started")
      || (event.eventType === "producer.stopped" && index !== lines.length - 1)) {
      return { events: [], issues: [auditIssue("sequence-gap", sessionId)], total: lines.length };
    }
    events.push(event);
  }
  if (events.length === 0) issues.push(auditIssue("missing-streams", sessionId));
  else if (events.at(-1)?.eventType !== "producer.stopped") issues.push(auditIssue("stream-unclosed", sessionId, "warning"));
  return { events, issues, total: lines.length };
}

async function readSession(parent: LocalFileScope, name: string, id: string, budget: ReadBudget): Promise<AuditSessionRecords> {
  const result: AuditSessionRecords = {
    id, manifest: null, events: [], issues: [], totalRecords: 0, validRecords: 0,
    duplicateEvents: 0, excludedWorkflowIds: [], excludeAllWorkflows: false,
  };
  let scope: LocalFileScope;
  try {
    scope = await childScope(parent, name);
    const value = parseJson(await readBounded(scope, "session.json", AUDIT_LIMITS.maxManifestBytes, budget));
    if (unsupportedVersion(value)) {
      result.issues.push(auditIssue("unsupported-version", id));
      return result;
    }
    const manifest = AuditManifestSchema.safeParse(value);
    if (!manifest.success) {
      result.issues.push(auditIssue("invalid-manifest", id));
      return result;
    }
    if (manifest.data.auditSessionId !== id) {
      result.issues.push(auditIssue("identity-mismatch", id));
      return result;
    }
    result.manifest = manifest.data;
  } catch (error) {
    const code = knownReadError(error);
    if (code === null) throw error;
    result.issues.push(auditIssue(code === "invalid-event" ? "invalid-manifest" : code, id));
    return result;
  }
  try {
    const streams = await childScope(scope, "events");
    const files = await entries(streams, AUDIT_LIMITS.maxStreamsPerSession);
    if (files.length === 0) result.issues.push(auditIssue("missing-streams", id));
    for (const entry of files) {
      const producerId = entry.name.endsWith(".jsonl") ? entry.name.slice(0, -6) : "";
      if (!UUID.test(producerId) || !entry.isFile() || entry.isSymbolicLink()) {
        result.issues.push(auditIssue("unexpected-entry", id));
        continue;
      }
      try {
        const stream = parseAuditStream(await readBounded(streams, entry.name, AUDIT_LIMITS.maxStreamBytes, budget), id, producerId);
        result.totalRecords += stream.total;
        budget.events += stream.total;
        if (budget.events > AUDIT_LIMITS.maxEvents || result.totalRecords > AUDIT_LIMITS.maxEventsPerSession) {
          result.events = [];
          result.issues.push(auditIssue("limit-exceeded", id));
          break;
        }
        result.events.push(...stream.events);
        result.issues.push(...stream.issues);
      } catch (error) {
        const code = knownReadError(error);
        if (code === null) throw error;
        result.issues.push(auditIssue(code, id));
      }
    }
  } catch (error) {
    const code = knownReadError(error);
    if (code === null) throw error;
    result.issues.push(auditIssue(code, id));
  }
  result.validRecords = result.events.length;
  return result;
}

export async function readAuditDirectory(directory: string): Promise<AuditDataset> {
  if (!isAbsolute(directory)) throw new AuditError("unsafe-audit-path", "Select an absolute local audit root, not a relative path.");
  let root: LocalFileScope;
  let sessions: LocalFileScope;
  try {
    root = await LocalFileScope.open(directory);
    sessions = await childScope(root, "sessions");
  } catch (error) {
    const code = knownReadError(error);
    if (code === null) throw error;
    throw new AuditError(code === "unsafe-path" ? "unsafe-audit-path" : "audit-unavailable",
      "The selected audit root must contain an ordinary sessions directory. No demo fallback or empty successful report was used.", { cause: error });
  }
  const dataset: AuditDataset = { sessions: [], issues: [], observedAt: new Date().toISOString() };
  const budget: ReadBudget = { bytes: 0, events: 0 };
  for (const entry of await entries(sessions, AUDIT_LIMITS.maxDirectoryEntries)) {
    if (entry.name === ".gitignore") continue;
    const id = entry.name.endsWith(".session") ? entry.name.slice(0, -8) : "";
    if (!UUID.test(id) || !entry.isDirectory() || entry.isSymbolicLink()) {
      dataset.issues.push(auditIssue("unexpected-entry", null));
      continue;
    }
    if (dataset.sessions.length >= AUDIT_LIMITS.maxSessions) {
      dataset.issues.push(auditIssue("limit-exceeded", null));
      break;
    }
    dataset.sessions.push(await readSession(sessions, entry.name, id, budget));
    if (budget.bytes >= AUDIT_LIMITS.maxRootBytes || budget.events >= AUDIT_LIMITS.maxEvents) {
      dataset.issues.push(auditIssue("limit-exceeded", null));
      break;
    }
  }
  await root.check();
  dataset.issues = dataset.issues.slice(0, AUDIT_LIMITS.maxIssues);
  return dataset;
}
