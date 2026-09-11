import assert from "node:assert/strict";
import test from "node:test";
import { PreparedContextSchema, createArtifact, hashText } from "@context-overflow/core";
import type { PreparedContext } from "@context-overflow/core";
import { IntegrityError, loadPreparedContext, prepareContext, retrieveContent, validatePreparedContext } from "@context-overflow/reducer";
import { StoreError } from "@context-overflow/retrieval";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore, localRecord } from "./reduction-helpers.ts";

async function subject() {
  const content = "ERROR synthetic repeat \u{1f600}\r\n".repeat(50)
    + "WARN unique synthetic cause\r\n"
    + "INFO heartbeat ok\r\n".repeat(60)
    + "ERROR synthetic unique ending\r\n";
  const intake = intakeOf([{ id: "original", content }, { id: "other", content: "ERROR independent source\n" }], "diagnose");
  const store = new MemoryStore();
  const result = await prepareContext(intake, store);
  assert.ok(result.document.context.transformations.length >= 2);
  return { intake, store, result };
}

function omission(document: PreparedContext) {
  const mapping = document.mappings.find((value) => value.kind === "omitted");
  assert.ok(mapping?.kind === "omitted");
  return mapping;
}

test("an otherwise schema-valid removed occurrence cannot cross the independent canonical extraction boundary", async () => {
  const { intake, store, result } = await subject();
  const altered = structuredClone(result.document);
  const removed = altered.context.evidenceManifest.shift();
  assert.ok(removed);
  altered.evidenceCoverage.shift();
  for (const entry of altered.context.retrievalIndex) {
    entry.evidenceIds = entry.evidenceIds.filter((id) => id !== removed.id);
  }
  PreparedContextSchema.parse(altered);
  await assert.rejects(() => validatePreparedContext(intake, altered, store),
    (error: unknown) => error instanceof IntegrityError && error.code === "evidence-coverage");
});

test("removed/moved/duplicated/foreign mappings, altered output and forged ordered transformations all fail closed", async (context) => {
  const { intake, store, result } = await subject();
  const mutations: { name: string; apply: (document: PreparedContext) => void }[] = [
    { name: "removed retained range", apply: (doc) => { doc.mappings.shift(); } },
    { name: "missing omission", apply: (doc) => { doc.mappings = doc.mappings.filter((item) => item !== omission(doc)); } },
    { name: "duplicate source range", apply: (doc) => { const first = doc.mappings[0]; assert.ok(first); doc.mappings.splice(1, 0, structuredClone(first)); } },
    { name: "moved range", apply: (doc) => { doc.mappings.reverse(); } },
    { name: "foreign source identity", apply: (doc) => { omission(doc).source.artifactId = "foreign"; } },
    { name: "incorrect utf8 range", apply: (doc) => { omission(doc).source.range.utf8.start += 1; } },
    { name: "surrogate split", apply: (doc) => {
      const first = doc.mappings[0]; assert.ok(first);
      first.source.range.utf16.end = "ERROR synthetic repeat ".length + 1;
    } },
    { name: "moved output mapping", apply: (doc) => { omission(doc).outputRange.utf16.start += 1; } },
    { name: "duplicated output destination", apply: (doc) => {
      const first = doc.mappings[0]; assert.ok(first);
      omission(doc).outputRange = structuredClone(first.outputRange);
    } },
    { name: "rewritten retained text", apply: (doc) => { doc.context.preparedText = doc.context.preparedText.replace("ERROR synthetic repeat", "ERROR rewritten repeat"); } },
    { name: "duplicated synthetic header", apply: (doc) => { doc.context.preparedText += "\nReadiness: ready\n"; } },
    { name: "removed transformation", apply: (doc) => { doc.context.transformations.shift(); } },
    { name: "reordered transformations", apply: (doc) => { doc.context.transformations.reverse(); } },
    { name: "forged operation", apply: (doc) => {
      const record = doc.context.transformations[0]; assert.ok(record);
      doc.context.transformations[0] = {
        id: record.id, affectedRanges: record.affectedRanges, tokenChange: record.tokenChange,
        retrievalHandle: record.retrievalHandle, reason: record.reason, operation: "restore",
      };
    } },
    { name: "forged reason", apply: (doc) => { const record = doc.context.transformations[0]; assert.ok(record); record.reason = "Unverified removal"; } },
    { name: "forged original transform range", apply: (doc) => {
      const reference = doc.context.transformations[0]?.affectedRanges[0]; assert.ok(reference);
      reference.range.utf16.start += 1;
    } },
    { name: "forged repetition count", apply: (doc) => {
      const record = doc.context.transformations.find((item) => item.operation === "collapse-repetition");
      assert.ok(record?.operation === "collapse-repetition"); record.occurrenceCount += 1;
    } },
    { name: "changed transform delta", apply: (doc) => {
      const record = doc.context.transformations[0]; assert.ok(record);
      record.tokenChange.after.count += 1; record.tokenChange.delta += 1;
    } },
    { name: "changed total count", apply: (doc) => { doc.tokenChange.before.count += 100; doc.tokenChange.delta -= 100; } },
    { name: "wrong retrieval hash", apply: (doc) => {
      const entry = doc.context.retrievalIndex[0]; assert.ok(entry); entry.hash = `sha256:${"0".repeat(64)}`;
    } },
    { name: "removed source record", apply: (doc) => { doc.context.retrievalIndex.shift(); } },
    { name: "missing blob provenance", apply: (doc) => {
      const entry = doc.context.retrievalIndex[0]; assert.ok(entry); entry.sources[0] = { artifactId: "foreign", range: entry.sources[0]?.range ?? omission(doc).source.range };
    } },
    { name: "removed evidence coverage", apply: (doc) => { doc.evidenceCoverage.shift(); } },
    { name: "moved evidence output", apply: (doc) => {
      const coverage = doc.evidenceCoverage.find((item) => item.outputRange !== null);
      assert.ok(coverage?.outputRange); coverage.outputRange.utf8.start += 1;
    } },
    { name: "forged storage occurrence", apply: (doc) => {
      const coverage = doc.evidenceCoverage[0]; assert.ok(coverage); coverage.storage.range.utf16.start += 1;
    } },
    { name: "changed package ID", apply: (doc) => { doc.context.id = "foreign-package"; } },
  ];
  for (const mutation of mutations) {
    await context.test(mutation.name, async () => {
      const altered = structuredClone(result.document);
      mutation.apply(altered);
      await assert.rejects(() => validatePreparedContext(intake, altered, store), IntegrityError);
    });
  }
});

test("self-consistent rehashed replacements and policy changes cannot replace the caller's independently expected case", async () => {
  const { intake, store, result } = await subject();
  const alternate = structuredClone(intake);
  const first = alternate.sources[0];
  assert.ok(first);
  first.artifact = createArtifact({ ...first.artifact, content: first.artifact.content.replaceAll("synthetic", "different") });
  const replacement = await prepareContext(alternate, store);
  PreparedContextSchema.parse(replacement.document);
  await assert.rejects(() => validatePreparedContext(intake, replacement.document, store), /identity does not match/);
  await store.putPackage(result.caseHandle, localRecord(replacement.document));
  await assert.rejects(() => loadPreparedContext(store, result.caseHandle), /identity does not match/);
  await assert.rejects(() => validatePreparedContext(intake, result.document, store, { neighborLines: 0 }), /identity does not match/);

  const rawReplacement = store.blobs.get(replacement.caseHandle);
  assert.ok(rawReplacement);
  store.blobs.set(result.caseHandle, rawReplacement);
  await assert.rejects(() => loadPreparedContext(store, result.caseHandle), /independently expected retrieval handle/);
});

test("forged classifier or intent metadata cannot suppress source protection or uncertainty", async () => {
  const source = intakeOf([{ id: "code", content: "export const synthetic = true;\n" }], "diagnose");
  const log = intakeOf([{ id: "log", content: "INFO synthetic event\n" }], "diagnose");
  const first = source.sources[0];
  const label = log.sources[0]?.classification;
  assert.ok(first && label);
  first.artifact.type = "log";
  first.classification = label;
  await assert.rejects(() => prepareContext(source, new MemoryStore()), /classification metadata inconsistent/);
  const intent = intakeOf([{ id: "task", content: "ERROR synthetic failure\n" }]);
  intent.request = "Summarize the synthetic output.";
  await assert.rejects(() => prepareContext(intent, new MemoryStore()), /Task intent must match/);
});

test("all blobs are required even when originals could reconstruct a missing omission, and corrupt reads never succeed", async () => {
  const { intake, store, result } = await subject();
  const missing = omission(result.document).retrievalHandle;
  const saved = store.blobs.get(missing);
  assert.ok(saved);
  store.blobs.delete(missing);
  await assert.rejects(() => validatePreparedContext(intake, result.document, store), StoreError);
  await assert.rejects(() => retrieveContent(store, result.caseHandle, { handle: result.document.context.retrievalIndex[0]?.handle ?? "" }), StoreError);
  const corrupt = Buffer.from(saved);
  corrupt[0] = corrupt[0] === 65 ? 66 : 65;
  store.blobs.set(missing, corrupt);
  await assert.rejects(() => validatePreparedContext(intake, result.document, store), /independently expected retrieval handle/);
  store.blobs.set(missing, saved);
  await validatePreparedContext(intake, result.document, store);
  store.packages.delete(result.caseHandle);
  await assert.rejects(() => loadPreparedContext(store, result.caseHandle), StoreError);
});

test("warnings/readiness cannot be silently dropped and unknown handles cannot expose another stored case", async () => {
  const content = "TypeError: synthetic secret-marker\n    at broken (\n";
  const intake = intakeOf([{ id: "uncertain", content }], "diagnose");
  const store = new MemoryStore();
  const result = await prepareContext(intake, store);
  const altered = structuredClone(result.document);
  altered.context.warnings = [];
  altered.context.readiness = { status: "ready" };
  await assert.rejects(() => validatePreparedContext(intake, altered, store), (error: unknown) => {
    assert.ok(error instanceof IntegrityError);
    assert.ok(!error.message.includes("secret-marker"));
    return true;
  });
  const foreign = await store.putBlob(Buffer.from("synthetic unrelated private bytes"));
  await assert.rejects(() => retrieveContent(store, result.caseHandle, { handle: foreign }), /not a source or omission/);
  await assert.rejects(() => retrieveContent(store, result.caseHandle, { handle: result.caseHandle }), /not a source or omission/);
  await assert.rejects(() => retrieveContent(store, result.caseHandle, { evidenceId: "evidence:foreign:0:1:code" }), /does not belong/);
});

test("truncated/malformed, duplicate-key and noncanonical stored JSON cannot be interpreted as successful packages", async () => {
  const { store, result } = await subject();
  for (const bytes of [
    Buffer.from('{"schemaVersion":'),
    Buffer.from([0xff, 0xfe]),
    Buffer.from(JSON.stringify(result.document, null, 2)),
    Buffer.from(JSON.stringify(result.document).replace('{"schemaVersion":1,', '{"schemaVersion":1,"schemaVersion":1,')),
  ]) {
    await store.putPackage(result.caseHandle, bytes);
    await assert.rejects(() => loadPreparedContext(store, result.caseHandle), IntegrityError);
  }
  const noncanonicalRoot = Buffer.from(JSON.stringify(result.root, null, 2));
  const handle = await store.putBlob(noncanonicalRoot);
  assert.equal(handle, `blob:${hashText(noncanonicalRoot.toString("utf8"))}`);
  await assert.rejects(() => loadPreparedContext(store, handle), /not the exact canonical case/);
});
