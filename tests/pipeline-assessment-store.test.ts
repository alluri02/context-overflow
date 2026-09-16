import assert from "node:assert/strict";
import test from "node:test";
import { getPipelineAssessment, putPipelineAssessment } from "@context-overflow/review";
import type { ReviewStore } from "@context-overflow/retrieval";

function storeWith(bytes: Uint8Array): ReviewStore {
  return {
    async putBlob() { return "blob:sha256:" + "0".repeat(64); },
    async getBlob() { return bytes; },
    async putPackage() {},
    async getPackage() { return bytes; },
    async readJournal() { return null; },
    async appendJournal() { throw new Error("not reached"); },
  };
}

test("assessment reads fail closed for missing/tampered content", async () => {
  await assert.rejects(
    () => getPipelineAssessment(storeWith(Buffer.from('{"body":{},"digest":"sha256:' + "0".repeat(64) + '"}')), "blob:sha256:" + "1".repeat(64)),
    /tampered|invalid/,
  );
});

test("assessment publication validates the body before content-store publication", async () => {
  let writes = 0;
  const store = storeWith(new Uint8Array());
  store.putBlob = async () => { writes += 1; return "blob:sha256:" + "0".repeat(64); };
  await assert.rejects(
    () => putPipelineAssessment(store, { body: {} as never, digest: "sha256:" + "0".repeat(64) }),
    /invalid|expected/i,
  );
  assert.equal(writes, 0);
});
