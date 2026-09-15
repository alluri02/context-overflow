import assert from "node:assert/strict";
import test from "node:test";
import { PreparationRootSchema, hashBytes, hashText, sourceRangeFor, utf8EstimateTokenizer } from "@context-overflow/core";
import type { PreparationRoot } from "@context-overflow/core";
import { caseHandleFor, loadPreparedContext, prepareContext, prepareScopedContext, restoreOmission, retrieveContent } from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryStore, assertExactCoverage } from "./reduction-helpers.ts";

test("restoration retains one exact occurrence, not all sources sharing an omission hash", async () => {
  const content = "\ufeffINFO synthetic startup\r\n" + "ERROR synthetic e\u0301 \u{1f600}\0\r\n".repeat(50) + "WARN unique end\r";
  const intake = intakeOf([{ id: "first", content }, { id: "second", content }], "diagnose");
  const store = new MemoryStore();
  const before = await prepareContext(intake, store, { neighborLines: 0 });
  const omissions = before.document.mappings.filter((mapping) => mapping.kind === "omitted");
  assert.equal(omissions.length, 2);
  const first = omissions[0];
  const second = omissions[1];
  assert.ok(first && second);
  assert.equal(first.retrievalHandle, second.retrievalHandle);
  const originalRootBytes = await store.getBlob(before.caseHandle);
  const originalDocumentBytes = await store.getPackage(before.caseHandle);
  const restored = await restoreOmission(store, before.caseHandle, first.transformationId);
  assert.notEqual(restored.caseHandle, before.caseHandle);
  assert.equal(restored.root.schemaVersion, 2);
  assert.deepEqual(restored.root.intake, before.root.intake);
  assert.equal(restored.document.context.transformations.length, 1);
  assert.ok(restored.document.tokenChange.after.count > before.document.tokenChange.after.count);
  assert.ok(restored.document.mappings.some((mapping) => mapping.kind === "omitted"
    && mapping.source.artifactId === "second" && mapping.retrievalHandle === first.retrievalHandle));
  assert.ok(restored.document.mappings.some((mapping) => mapping.kind === "retained"
    && mapping.source.artifactId === "first" && mapping.source.range.utf16.start <= first.source.range.utf16.start
    && mapping.source.range.utf16.end >= first.source.range.utf16.end));
  if (restored.root.schemaVersion === 2) {
    assert.deepEqual(restored.root.restorations, [{
      fromCaseHandle: before.caseHandle, transformationId: first.transformationId,
      source: first.source, retrievalHandle: first.retrievalHandle,
    }]);
  }
  await assertExactCoverage(restored, store);
  assert.deepEqual(await store.getBlob(before.caseHandle), originalRootBytes);
  assert.deepEqual(await store.getPackage(before.caseHandle), originalDocumentBytes);
  assert.deepEqual((await loadPreparedContext(store, restored.caseHandle)).document, restored.document);
  assert.deepEqual((await loadPreparedContext(store, before.caseHandle)).document, before.document);
});

test("same-source equal-content omissions remain separate, and every remaining omission can be restored", async () => {
  const repeated = "ERROR synthetic repeated failure\r\n".repeat(60);
  const intake = intakeOf([{ id: "same-source", content: repeated + "WARN unique divider\r\n" + repeated }], "diagnose");
  const store = new MemoryStore();
  let result = await prepareContext(intake, store, { neighborLines: 0 });
  const original = result;
  const omissions = result.document.mappings.filter((mapping) => mapping.kind === "omitted");
  assert.equal(omissions.length, 2);
  assert.equal(omissions[0]?.retrievalHandle, omissions[1]?.retrievalHandle);
  const second = omissions[1];
  assert.ok(second);
  result = await restoreOmission(store, result.caseHandle, second.transformationId);
  assert.equal(result.document.context.transformations.length, 1);
  assert.deepEqual(result.document.mappings.find((mapping) => mapping.kind === "omitted")?.source, omissions[0]?.source);
  const remaining = result.document.context.transformations[0];
  assert.ok(remaining);
  result = await restoreOmission(store, result.caseHandle, remaining.id);
  assert.equal(result.document.context.transformations.length, 0);
  assert.equal(result.document.tokenChange.delta, 0);
  assert.equal(result.root.schemaVersion === 2 && result.root.restorations.length, 2);
  assert.deepEqual(result.root.intake, original.root.intake);
  await assertExactCoverage(result, store);
  await assert.rejects(() => restoreOmission(store, result.caseHandle, remaining.id), /exact omission/);
});

test("legacy v1 roots retain their exact old field order and identity without new defaults", async () => {
  const intake = intakeOf([{ id: "legacy", content: "ERROR synthetic legacy\n".repeat(40) }], "diagnose");
  const store = new MemoryStore();
  const result = await prepareContext(intake, store, { neighborLines: 2 });
  const legacy = {
    schemaVersion: 1, method: "reversible-v1",
    intake, options: { neighborLines: 2 }, tokenizer: result.root.tokenizer,
  };
  const legacyBytes = Buffer.from(JSON.stringify(legacy));
  const expected = `blob:${hashBytes(legacyBytes)}`;
  assert.equal(expected, result.caseHandle);
  assert.equal(JSON.stringify(PreparationRootSchema.parse(legacy)), JSON.stringify(legacy));
  assert.deepEqual(await store.getBlob(expected), legacyBytes);
  const loaded = await loadPreparedContext(store, expected);
  assert.equal(loaded.root.schemaVersion, 1);
  assert.equal("restorations" in loaded.root, false);
  await assertExactCoverage(loaded, store);
});

test("scoped v3 roots have distinct identity and reject unverified or ambiguous ranges without changing v1", () => {
  const content = "first\nselected\nlast\n";
  const intake = intakeOf([{ id: "scoped", content }], "review");
  const legacy = PreparationRootSchema.parse({
    schemaVersion: 1,
    method: "reversible-v1",
    intake,
    options: { neighborLines: 2 },
    tokenizer: utf8EstimateTokenizer.descriptor,
  });
  const selected = sourceRangeFor(content, 6, 15);
  const candidate = {
    schemaVersion: 3,
    method: "reversible-scoped-v1",
    intake,
    options: { neighborLines: 2 },
    tokenizer: utf8EstimateTokenizer.descriptor,
    scope: {
      kind: "explicit-source-range",
      ranges: [{ artifactId: "scoped", range: selected, expectedHash: hashText("selected\n"), role: "selected" }],
    },
  };
  const parsed = PreparationRootSchema.safeParse(candidate);
  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  assert.notEqual(caseHandleFor(parsed.data), caseHandleFor(legacy));
  assert.throws(() => PreparationRootSchema.parse({
    ...candidate,
    scope: { ...candidate.scope, ranges: [{ ...candidate.scope.ranges[0], expectedHash: hashText("wrong") }] },
  }), /scope.*hash|hash.*scope/i);
  assert.throws(() => PreparationRootSchema.parse({
    ...candidate,
    scope: { ...candidate.scope, ranges: [candidate.scope.ranges[0], candidate.scope.ranges[0]] },
  }), /overlap|order/i);
  assert.equal(JSON.stringify(PreparationRootSchema.parse(legacy)), JSON.stringify(legacy));
});

test("scoped v3 preparation retains selected bytes and retrieves excluded bytes exactly", async () => {
  const prefix = "first\n".repeat(100);
  const suffix = "last\n".repeat(100);
  const content = `${prefix}selected\n${suffix}`;
  const intake = intakeOf([{ id: "scoped", content }], "review");
  const root = PreparationRootSchema.parse({
    schemaVersion: 3,
    method: "reversible-scoped-v1",
    intake,
    options: { neighborLines: 2 },
    tokenizer: utf8EstimateTokenizer.descriptor,
    scope: {
      kind: "explicit-source-range",
      ranges: [{ artifactId: "scoped", range: sourceRangeFor(content, prefix.length, prefix.length + 9), expectedHash: hashText("selected\n"), role: "selected" }],
    },
  }) as Extract<PreparationRoot, { schemaVersion: 3 }>;
  const store = new MemoryStore();
  const result = await prepareScopedContext(root, store);
  assert.equal(result.root.schemaVersion, 3);
  assert.match(result.document.context.preparedText, /selected/);
  assert.doesNotMatch(result.document.context.preparedText, /first\n/);
  assert.doesNotMatch(result.document.context.preparedText, /last\n/);
  const omission = result.document.mappings.find((mapping) => mapping.kind === "omitted");
  assert.ok(omission);
  assert.deepEqual(await retrieveContent(store, result.caseHandle, { handle: omission.retrievalHandle }), Buffer.from(prefix, "utf8"));
  const restored = await restoreOmission(store, result.caseHandle, omission.transformationId);
  assert.equal(restored.root.schemaVersion, 3);
  assert.ok(restored.root.schemaVersion === 3 && restored.root.restorations);
  assert.equal(restored.root.restorations.length, 1);
  assert.match(restored.document.context.preparedText, new RegExp(`${prefix.slice(0, 12)}selected`));
});

test("restoring a repeated block never creates new omissions from previously visible boundary copies", async () => {
  const block = Array.from({ length: 16 }, (_, index) => `INFO heartbeat ok${" ".repeat(index)}\n`).join("");
  const intake = intakeOf([{ id: "boundaries", content: "ERROR synthetic before\n" + block.repeat(50) + "ERROR synthetic after\n" }], "diagnose");
  const store = new MemoryStore();
  const original = await prepareContext(intake, store, { neighborLines: 100 });
  assert.equal(original.document.context.transformations.length, 1);
  const restored = await restoreOmission(store, original.caseHandle, original.document.context.transformations[0]!.id);
  assert.equal(restored.document.context.transformations.length, 0);
  assert.equal(restored.document.tokenChange.delta, 0);
  await assertExactCoverage(restored, store);
});

test("restored roots reject forged coordinates, missing sources, overlapping choices and altered retained byte hashes", async () => {
  const store = new MemoryStore();
  const initial = await prepareContext(intakeOf([{ id: "x", content: "ERROR synthetic repeat\n".repeat(60) }], "diagnose"), store);
  const transformation = initial.document.context.transformations[0];
  assert.ok(transformation);
  const restored = await restoreOmission(store, initial.caseHandle, transformation.id);
  assert.equal(restored.root.schemaVersion, 2);
  if (restored.root.schemaVersion !== 2) {
    throw new Error("Expected a restored root.");
  }
  for (const mutate of [
    (root: typeof restored.root) => { if (root.schemaVersion === 2) root.restorations[0]!.fromCaseHandle = `blob:sha256:${"0".repeat(64)}`; },
    (root: typeof restored.root) => { if (root.schemaVersion === 2) root.restorations[0]!.source.range.utf8.start += 1; },
    (root: typeof restored.root) => { if (root.schemaVersion === 2) root.restorations[0]!.source.artifactId = "foreign"; },
    (root: typeof restored.root) => { if (root.schemaVersion === 2) root.restorations.push(root.restorations[0]!); },
    (root: typeof restored.root) => { if (root.schemaVersion === 2) root.restorations[0]!.retrievalHandle = `blob:sha256:${"0".repeat(64)}`; },
  ]) {
    const root = structuredClone(restored.root);
    mutate(root);
    const handle = caseHandleFor(root);
    await store.putBlob(Buffer.from(JSON.stringify(root)));
    const document = structuredClone(restored.document);
    document.caseHandle = handle;
    document.context.id = `context-${handle.slice(12)}`;
    await store.putPackage(handle, Buffer.from(JSON.stringify(document)));
    await assert.rejects(() => loadPreparedContext(store, handle), /restoration|Restoration/);
  }
  await assert.rejects(() => restoreOmission(store, initial.caseHandle, transformation.retrievalHandle), /exact omission/);
});
