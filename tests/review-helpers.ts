import { randomUUID } from "node:crypto";
import { hashBytes } from "@context-overflow/core";
import { StoreError } from "@context-overflow/retrieval";
import type { JournalHead, JournalKind, JournalVersion, ReviewStore } from "@context-overflow/retrieval";
import { MemoryStore } from "./reduction-helpers.ts";

export class MemoryReviewStore extends MemoryStore implements ReviewStore {
  readonly journals = new Map<string, Uint8Array[]>();
  failPackage = false;
  failNextPackageRead = false;

  snapshotJournals(): Map<string, string[]> {
    return new Map([...this.journals].map(([key, records]) => [key, records.map((bytes) => Buffer.from(bytes).toString("base64"))]));
  }

  async readJournal(kind: JournalKind, handle: string): Promise<JournalHead | null> {
    const records = this.journals.get(`${kind}:${handle}`) ?? [];
    const bytes = records.at(-1);
    return bytes === undefined ? null : { revision: records.length, digest: hashBytes(bytes), bytes: Buffer.from(bytes) };
  }

  async appendJournal(kind: JournalKind, handle: string, expected: JournalVersion, bytes: Uint8Array): Promise<JournalHead> {
    const key = `${kind}:${handle}`;
    const records = this.journals.get(key) ?? [];
    const previous = records.at(-1);
    if (records.length !== expected.revision || (previous === undefined ? null : hashBytes(previous)) !== expected.digest) {
      throw new StoreError("write-conflict", "The synthetic journal changed concurrently.");
    }
    records.push(Buffer.from(bytes));
    this.journals.set(key, records);
    return { revision: records.length, digest: hashBytes(bytes), bytes: Buffer.from(bytes) };
  }

  override async putPackage(handle: string, bytes: Uint8Array): Promise<void> {
    const head = await this.readJournal("preparation", handle);
    await this.appendJournal("preparation", handle, head ?? { revision: 0, digest: null },
      Buffer.from(JSON.stringify({ preparationId: randomUUID() })));
    if (this.failPackage) {
      throw new StoreError("store-io", "Synthetic package publication failed.");
    }
    await super.putPackage(handle, bytes);
  }

  override async getPackage(handle: string): Promise<Uint8Array> {
    if (this.failNextPackageRead) {
      this.failNextPackageRead = false;
      throw new StoreError("store-io", "Synthetic transient package read failed.");
    }
    return super.getPackage(handle);
  }
}
