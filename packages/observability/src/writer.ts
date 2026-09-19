import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { LocalFileScope } from "@context-overflow/intake";
import {
  AUDIT_LIMITS,
  AuditError,
  AuditEventSchema,
  AuditManifestSchema,
} from "./contracts.js";
import type {
  AuditEvent,
  AuditEventType,
  AuditManifest,
  EventOf,
} from "./contracts.js";

export interface AuditEventContext {
  workflowId?: string | null;
  operationId?: string | null;
  causedByEventId?: string | null;
  occurredAt?: string;
}

export interface LocalAuditWriterOptions {
  auditRoot: string;
  manifest: AuditManifest;
  producer: AuditEvent["producer"];
}

function isCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function ensureDirectory(path: string): Promise<LocalFileScope> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  return LocalFileScope.open(path);
}

async function ensureGitIgnore(root: LocalFileScope): Promise<void> {
  try {
    await writeFile(join(root.directory, ".gitignore"), "*\n!.gitignore\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!isCode(error, "EEXIST")) throw error;
    await root.file(".gitignore");
  }
}

async function publishManifest(scope: LocalFileScope, manifest: AuditManifest): Promise<boolean> {
  const path = join(scope.directory, "session.json");
  const bytes = `${JSON.stringify(manifest, null, 2)}\n`;
  try {
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (!isCode(error, "EEXIST")) throw error;
  }
  const selected = await scope.file("session.json");
  if (Number(selected.stat.size) > AUDIT_LIMITS.maxManifestBytes) {
    throw new AuditError("audit-limit", "The existing audit manifest exceeds its size limit.");
  }
  let existing: unknown;
  try {
    existing = JSON.parse(await readFile(selected.path, "utf8"));
  } catch (error) {
    throw new AuditError("invalid-audit", "The existing audit manifest is not valid JSON.", { cause: error });
  }
  const parsed = AuditManifestSchema.safeParse(existing);
  if (!parsed.success || !isDeepStrictEqual(parsed.data, manifest)) {
    throw new AuditError("invalid-audit", "The existing audit session manifest does not match this producer.");
  }
  return false;
}

export class LocalAuditWriter {
  readonly sessionId: string;
  readonly producerId: string;
  readonly #producer: AuditEvent["producer"];
  readonly #stream: FileHandle;
  #sequence = 0;
  #bytes = 0;
  #closed = false;
  #closing = false;
  #tail: Promise<void> = Promise.resolve();

  private constructor(options: {
    sessionId: string;
    producerId: string;
    producer: AuditEvent["producer"];
    stream: FileHandle;
  }) {
    this.sessionId = options.sessionId;
    this.producerId = options.producerId;
    this.#producer = options.producer;
    this.#stream = options.stream;
  }

  static async open(options: LocalAuditWriterOptions): Promise<LocalAuditWriter> {
    if (!isAbsolute(options.auditRoot)) {
      throw new AuditError("unsafe-audit-path", "The audit writer requires an absolute local root.");
    }
    const manifest = AuditManifestSchema.parse(options.manifest);
    const root = await ensureDirectory(options.auditRoot);
    await ensureGitIgnore(root);
    const sessions = await ensureDirectory(join(root.directory, "sessions"));
    const session = await ensureDirectory(join(sessions.directory, `${manifest.auditSessionId}.session`));
    const created = await publishManifest(session, manifest);
    const events = await ensureDirectory(join(session.directory, "events"));
    const producerId = randomUUID();
    const stream = await open(
      join(events.directory, `${producerId}.jsonl`),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    const writer = new LocalAuditWriter({
      sessionId: manifest.auditSessionId,
      producerId,
      producer: options.producer,
      stream,
    });
    try {
      await writer.emit("producer.started", { appVersion: manifest.appVersion });
      if (created) await writer.emit("session.started", {});
      return writer;
    } catch (error) {
      await stream.close().catch(() => undefined);
      throw error;
    }
  }

  emit<T extends AuditEventType>(
    eventType: T,
    payload: EventOf<T>["payload"],
    context: AuditEventContext = {},
  ): Promise<EventOf<T>> {
    const operation = this.#tail.then(async () => {
      if (this.#closed || this.#closing) throw new AuditError("invalid-audit", "The audit producer stream is closed.");
      const timestamp = context.occurredAt ?? new Date().toISOString();
      const event = AuditEventSchema.parse({
        schemaVersion: 1,
        eventId: randomUUID(),
        auditSessionId: this.sessionId,
        producerInstanceId: this.producerId,
        producer: this.#producer,
        sequence: this.#sequence + 1,
        occurredAt: timestamp,
        recordedAt: new Date().toISOString(),
        workflowId: context.workflowId ?? null,
        operationId: context.operationId ?? null,
        causedByEventId: context.causedByEventId ?? null,
        eventType,
        payload,
      }) as EventOf<T>;
      const bytes = Buffer.from(`${JSON.stringify(event)}\n`);
      if (bytes.byteLength > AUDIT_LIMITS.maxEventBytes
        || this.#bytes + bytes.byteLength > AUDIT_LIMITS.maxStreamBytes) {
        throw new AuditError("audit-limit", "The audit producer stream exceeded its bounded write limit.");
      }
      await this.#stream.write(bytes);
      await this.#stream.sync();
      this.#sequence += 1;
      this.#bytes += bytes.byteLength;
      return event;
    });
    this.#tail = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async close(reason: EventOf<"producer.stopped">["payload"]["reason"] = "normal"): Promise<void> {
    if (this.#closed || this.#closing) return;
    try {
      await this.emit("producer.stopped", { reason });
      this.#closing = true;
      await this.#tail;
    } finally {
      this.#closed = true;
      await this.#stream.close();
    }
  }
}
