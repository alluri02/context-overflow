import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { PreparedContext } from "@context-overflow/core";
import { StoreError } from "@context-overflow/retrieval";
import type { ContentStore } from "@context-overflow/retrieval";
import type { ValidatedPreparation } from "@context-overflow/reducer";

export class MemoryStore implements ContentStore {
  readonly blobs = new Map<string, Uint8Array>();
  readonly packages = new Map<string, Uint8Array>();

  async putBlob(bytes: Uint8Array): Promise<string> {
    const handle = `blob:sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    this.blobs.set(handle, Buffer.from(bytes));
    return handle;
  }

  async getBlob(handle: string): Promise<Uint8Array> {
    const bytes = this.blobs.get(handle);
    if (bytes === undefined) {
      throw new StoreError("missing-record", "A synthetic blob is missing.");
    }
    return Buffer.from(bytes);
  }

  async putPackage(handle: string, bytes: Uint8Array): Promise<void> {
    this.packages.set(handle, Buffer.from(bytes));
  }

  async getPackage(handle: string): Promise<Uint8Array> {
    const bytes = this.packages.get(handle);
    if (bytes === undefined) {
      throw new StoreError("missing-record", "A synthetic package is missing.");
    }
    return Buffer.from(bytes);
  }
}

interface RepetitiveFixture {
  id: string;
  prefix: string;
  block: string;
  copies: number;
  suffix: string;
  numbered: boolean;
  operation: "collapse-repetition" | "fold-success";
  minimumReduction: number;
}

export async function repetitiveFixtures(): Promise<{ fixture: RepetitiveFixture; content: string }[]> {
  const fixtures: RepetitiveFixture[] = JSON.parse(await readFile(new URL("../fixtures/reduction/cases.json", import.meta.url), "utf8"));
  return fixtures.map((fixture) => ({
    fixture,
    content: fixture.prefix + Array.from({ length: fixture.copies }, (_, position) =>
      fixture.numbered ? fixture.block.replaceAll("{n}", String(position + 1)) : fixture.block).join("") + fixture.suffix,
  }));
}

export function localRecord(document: PreparedContext): Uint8Array {
  return Buffer.from(JSON.stringify(document), "utf8");
}

export async function assertExactCoverage(result: ValidatedPreparation, store: ContentStore): Promise<void> {
  const { root, document } = result;
  const output = Buffer.from(document.context.preparedText, "utf8");
  for (const { artifact } of root.intake.sources) {
    const original = Buffer.from(artifact.content, "utf8");
    const mappings = document.mappings.filter((mapping) => mapping.source.artifactId === artifact.id);
    let position = 0;
    const reconstructed: Uint8Array[] = [];
    for (const mapping of mappings) {
      assert.equal(mapping.source.range.utf8.start, position);
      assert.ok(mapping.source.range.utf8.end > position);
      assert.equal(mapping.source.range.utf8.start, Buffer.byteLength(artifact.content.slice(0, mapping.source.range.utf16.start), "utf8"));
      assert.equal(mapping.source.range.utf8.end, Buffer.byteLength(artifact.content.slice(0, mapping.source.range.utf16.end), "utf8"));
      const exact = original.subarray(position, mapping.source.range.utf8.end);
      const actual = mapping.kind === "retained"
        ? output.subarray(mapping.outputRange.utf8.start, mapping.outputRange.utf8.end)
        : await store.getBlob(mapping.retrievalHandle);
      assert.deepEqual(Buffer.from(actual), exact);
      reconstructed.push(actual);
      position = mapping.source.range.utf8.end;
    }
    assert.equal(position, original.byteLength);
    assert.deepEqual(Buffer.concat(reconstructed), original, "Independent byte slices must reconstruct each entire source, including every newline.");
  }
  for (const [position, span] of document.context.evidenceManifest.entries()) {
    const coverage = document.evidenceCoverage[position];
    assert.ok(coverage);
    assert.equal(coverage.evidenceId, span.id);
    const source = root.intake.sources.find(({ artifact }) => artifact.id === span.artifactId)?.artifact;
    assert.ok(source);
    const original = Buffer.from(source.content, "utf8").subarray(span.range.utf8.start, span.range.utf8.end);
    assert.equal(span.hash, `sha256:${createHash("sha256").update(original).digest("hex")}`);
    const stored = await store.getBlob(coverage.storage.handle);
    assert.deepEqual(Buffer.from(stored.subarray(coverage.storage.range.utf8.start, coverage.storage.range.utf8.end)), original);
    if (coverage.outputRange !== null) {
      assert.deepEqual(output.subarray(coverage.outputRange.utf8.start, coverage.outputRange.utf8.end), original);
    }
  }
}
