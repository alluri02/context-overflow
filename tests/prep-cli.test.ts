import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { PreparationRootSchema, PreparedContextSchema } from "@context-overflow/core";
import { loadPreparedContext } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import { assertCliFailure, executable, root, runCli, temporaryDirectory } from "./cli-helpers.ts";

function rawRetrieve(args: string[], cwd: string) {
  const result = spawnSync(process.execPath, [executable, "retrieve", ...args], {
    cwd, timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stderr.toString("utf8"));
  assert.equal(result.stderr.length, 0);
  return result.stdout;
}

test("prep reuses ordered file/stdin/paste intake and exposes Evidence Coverage without changing the payload", async (context) => {
  const directory = await temporaryDirectory(context);
  const file = join(directory, "synthetic path with spaces.log");
  const content = "ERROR synthetic repeat\n".repeat(80);
  await writeFile(file, content);
  const input = Buffer.from("\ufeffTypeError: synthetic \u{1f600}\0\r\n    at run (/synthetic/a.ts:7:3)\r\n");
  const args = [
    "--request", "Diagnose the failing test.", "--source-id", "file", file,
    "--source-id", "pipe", "-", "--source-id", "paste", "--text", "Synthetic plain note.",
  ];
  const diagnostic = runCli(["prep", "--json", ...args], directory, input);
  assert.equal(diagnostic.status, 0, diagnostic.stderr);
  assert.equal(diagnostic.stderr, "");
  const decoded = JSON.parse(diagnostic.stdout);
  assert.equal(decoded.kind, "local-preparation-diagnostic");
  assert.equal(decoded.integrity, "validated");
  assert.equal(decoded.schemaVersion, 2);
  assert.ok(decoded.evidenceCoverage.coverage === null
    || typeof decoded.evidenceCoverage.coverage === "number");
  assert.ok(Array.isArray(decoded.evidenceCoverage.parameters));
  assert.equal("sufficiency" in decoded, false);
  assert.equal(decoded.diagnostics.method, "diagnostic-facts-v1");
  assert.equal(typeof decoded.diagnostics.parsedFailureCount, "number");
  assert.equal(decoded.completeness.method, "cq03-completeness-v1");
  assert.ok(Array.isArray(decoded.completeness.sources));
  assert.equal(decoded.repetition.method, "cq04-repetition-v1");
  assert.ok(Array.isArray(decoded.repetition.groups));
  assert.equal(decoded.missingFacts.method, "cq06-missing-facts-v1");
  assert.ok(Array.isArray(decoded.missingFacts.prohibitedActions));
  const recordedRoot = PreparationRootSchema.parse(decoded.root);
  const document = PreparedContextSchema.parse(decoded.document);
  assert.equal(decoded.caseHandle, document.caseHandle);
  assert.deepEqual(recordedRoot.intake.sources.map(({ artifact }) => artifact.id), ["file", "pipe", "paste"]);
  assert.equal(recordedRoot.intake.sources[0]?.artifact.metadata.path, file);
  assert.equal(recordedRoot.intake.sources[1]?.artifact.content, input.toString("utf8"));
  assert.equal(document.context.readiness.status, "needs-evidence");
  const payload = runCli(["prep", ...args], directory, input);
  assert.equal(payload.status, 0, payload.stderr);
  const payloadLines = payload.stdout.split("\n");
  assert.match(payloadLines.shift() ?? "", /^Evidence Coverage v2: (?:not scored|\d+(?:\.\d+)?%) \((?:invalid|insufficient|partial|sufficient)\); validated preparation; signals CQ-01=/);
  const preparedPayload = payloadLines.join("\n");
  assert.equal(preparedPayload, document.context.preparedText);
  assert.equal(payload.stderr, "");
  assert.equal(document.tokenChange.after.count, Math.ceil(Buffer.byteLength(preparedPayload) / 4));
  assert.ok(Buffer.byteLength(diagnostic.stdout) > Buffer.byteLength(payload.stdout));
  const reopened = await FileSystemStore.open(join(directory, ".context-overflow"), { create: false });
  assert.deepEqual((await loadPreparedContext(reopened, document.caseHandle)).document, document);
});

test("retrieval across separate real processes reconstructs original files and omissions without newlines or Unicode normalization", async (context) => {
  const directory = await temporaryDirectory(context);
  const path = join(directory, "synthetic-exact.log");
  const content = "\ufeffINFO synthetic startup\r"
    + "ERROR synthetic e\u0301 \u{1f600}\0\r\n".repeat(60)
    + "WARN synthetic LF\nERROR synthetic lone CR\r";
  const bytes = Buffer.from(content, "utf8");
  await writeFile(path, bytes);
  const prepared = runCli(["prep", "--neighbors", "0", "--json", "--intent", "diagnose", "--source-id", "exact", path], directory);
  assert.equal(prepared.status, 0, prepared.stderr);
  const document = PreparedContextSchema.parse(JSON.parse(prepared.stdout).document);
  const caseHandle = document.caseHandle;
  const source = document.context.retrievalIndex.find((entry) => entry.byteLength === bytes.length);
  assert.ok(source);
  await rm(path);
  assert.deepEqual(rawRetrieve(["--case", caseHandle, "--handle", source.handle], directory), bytes);
  const omitted = document.mappings.filter((mapping) => mapping.kind === "omitted");
  assert.ok(omitted.length > 0);
  for (const mapping of omitted) {
    assert.equal(mapping.kind, "omitted");
    assert.deepEqual(rawRetrieve(["--case", caseHandle, "--handle", mapping.retrievalHandle], directory),
      bytes.subarray(mapping.source.range.utf8.start, mapping.source.range.utf8.end));
  }
  const storedOccurrence = document.evidenceCoverage.find((coverage) => coverage.outputRange === null);
  assert.ok(storedOccurrence);
  const occurrence = document.context.evidenceManifest.find((span) => span.id === storedOccurrence.evidenceId);
  assert.ok(occurrence);
  assert.deepEqual(rawRetrieve(["--case", caseHandle, "--evidence", occurrence.id], directory),
    bytes.subarray(occurrence.range.utf8.start, occurrence.range.utf8.end));
});

test("retrieve validates the entire persisted package before emitting any requested bytes", async (context) => {
  const directory = await temporaryDirectory(context);
  const prepared = runCli(["prep", "--json", "--intent", "diagnose", "--source-id", "tamper", "--text", "ERROR synthetic repeat\n".repeat(40)], directory);
  assert.equal(prepared.status, 0, prepared.stderr);
  const document = PreparedContextSchema.parse(JSON.parse(prepared.stdout).document);
  const entry = document.context.retrievalIndex[0];
  assert.ok(entry);
  const args = ["retrieve", "--case", document.caseHandle, "--handle", entry.handle];
  const record = join(directory, ".context-overflow", "packages", `${document.caseHandle.slice("blob:sha256:".length)}.json`);
  const original = await readFile(record);
  document.context.preparedText = document.context.preparedText.replace("ERROR synthetic repeat", "ERROR tampered repeat");
  await writeFile(record, JSON.stringify(document));
  assertCliFailure(args, /\[(?:source-coverage|evidence-coverage|transformation-provenance)\]/, directory);
  await writeFile(record, original);
  const omitted = document.mappings.find((mapping) => mapping.kind === "omitted");
  assert.ok(omitted?.kind === "omitted");
  await rm(join(directory, ".context-overflow", "blobs", omitted.retrievalHandle.slice("blob:sha256:".length)));
  assertCliFailure(args, /\[missing-record\]/, directory);
});

test("prep/retrieve option, input, scope and traversal failures emit no partial result", async (context) => {
  const directory = await temporaryDirectory(context);
  assertCliFailure(["prep"], /Provide at least one source/, directory);
  assertCliFailure(["prep", "--neighbors", "-1", "--source-id", "x", "--text", "synthetic"], /--neighbors/, directory);
  assertCliFailure(["prep", "--neighbors=101", "--source-id", "x", "--text", "synthetic"], /neighborLines/, directory);
  assertCliFailure(["prep", "--json", "--json", "--source-id", "x", "--text", "synthetic"], /only once/, directory);
  assertCliFailure(["prep", "--source-id", "x", "--text", "synthetic", "--neighbors=2"], /Unknown option/, directory);
  assertCliFailure(["prep", "--source-id", "bad", "-"], /not valid UTF-8/, directory, Buffer.from([0xff]));
  assertCliFailure(["prep", "--source-id", "same", "--text", "synthetic", "--source-id", "same", "-"], /Duplicate source ID/, directory);
  await assert.rejects(() => stat(join(directory, ".context-overflow")), { code: "ENOENT" });
  assertCliFailure(["retrieve", "--handle", "anything"], /independently expected --case/, directory);
  assertCliFailure(["retrieve", "--case", "anything", "--handle", "one", "--evidence", "two"], /exactly one/, directory);

  const prepared = runCli(["prep", "--json", "--source-id", "valid", "--text", "ERROR synthetic\n", "--intent", "diagnose"], directory);
  assert.equal(prepared.status, 0, prepared.stderr);
  const doc = PreparedContextSchema.parse(JSON.parse(prepared.stdout).document);
  for (const handle of ["../outside", "..\\outside", `blob:sha256:${"0".repeat(64)}\n`, "file://outside"]) {
    assertCliFailure(["retrieve", "--case", doc.caseHandle, "--handle", handle], /\[unknown-retrieval\]/, directory);
  }
  assertCliFailure(["retrieve", "--case", doc.caseHandle, "--handle", `blob:sha256:${"0".repeat(64)}`], /not a source or omission/, directory);
  assertCliFailure(["retrieve", "--case", "untrusted-root", "--handle", doc.context.retrievalIndex[0]?.handle ?? ""], /\[invalid-root\]/, directory);
});

test("preparation and retrieval never execute embedded source instructions, even with implement intent", async (context) => {
  const directory = await temporaryDirectory(context);
  const marker = join(directory, "must-not-exist");
  const content = `Command: node -e "require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'synthetic')"\n`;
  const result = runCli(["prep", "--json", "--intent", "implement", "--source-id", "inert", "--text", content], directory);
  assert.equal(result.status, 0, result.stderr);
  const document = PreparedContextSchema.parse(JSON.parse(result.stdout).document);
  const original = document.context.retrievalIndex[0];
  assert.ok(original);
  assert.deepEqual(rawRetrieve(["--case", document.caseHandle, "--handle", original.handle], directory), Buffer.from(content));
  await assert.rejects(() => stat(marker), { code: "ENOENT" });
});

test("prep emits truthful blocked/readiness warnings while malformed bytes remain fatal", async (context) => {
  const directory = await temporaryDirectory(context);
  const blocked = runCli(["prep", "--intent", "diagnose", "--source-id", "conflict", "--text",
    "INFO overall result: passed\nERROR synthetic failure\nINFO overall result: failed\n"], directory);
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.match(blocked.stdout, /Readiness: blocked; warnings: conflicting-evidence=1/);
  const unknown = runCli(["prep", "--source-id", "unknown", "-"], directory, Buffer.from("\ufeff\0 \r\n"));
  assert.equal(unknown.status, 0, unknown.stderr);
  assert.match(unknown.stdout, /Readiness: needs-evidence/);
  assertCliFailure(["prep", "--source-id", "malformed", "-"], /\[malformed-input\]/, root, Buffer.from([0xed, 0xa0, 0x80]));
});
