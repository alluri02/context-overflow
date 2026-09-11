import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ArtifactOutputSchema, hashBytes } from "@context-overflow/core";
import { assertCliFailure as assertFailure, runCli as run, temporaryDirectory } from "./cli-helpers.ts";

const fixture = fileURLToPath(new URL("../fixtures/foundation/build.log", import.meta.url));
const golden = new URL("../fixtures/foundation/build.expected.json", import.meta.url);

test("the executable CLI matches the committed golden fixture deterministically", async () => {
  const expected = ArtifactOutputSchema.parse(JSON.parse(await readFile(golden, "utf8")));
  const args = ["artifact", "--source-id", "demo-build", fixture];
  const result = run(args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, `${JSON.stringify(expected, null, 2)}\n`);
  assert.equal(run(args).stdout, result.stdout);
  const parsed = ArtifactOutputSchema.parse(JSON.parse(result.stdout));
  assert.equal(parsed.artifact.byteLength, 168);
  assert.equal(parsed.artifact.hash, "sha256:239798fc0814b17f5acfa178d0a39f3be942bb8391f9d3cd266d48f390712946");
  assert.deepEqual(Buffer.from(parsed.artifact.content), await readFile(fixture));
});

test("CLI preserves LF, CRLF, Unicode, and BOM from a path with spaces outside the checkout", async (context) => {
  const directory = await temporaryDirectory(context);
  const cases = [
    "Error\nError\n",
    "Error\r\nError\r\n",
    "Error\r\n\u{1f600}\u00e9e\u0301\n",
    "\ufeffError\r\n",
    "\ufeff",
    "embedded\u0000value\n",
  ];
  for (const [index, content] of cases.entries()) {
    const name = `synthetic case ${index}.log`;
    const bytes = Buffer.from(content, "utf8");
    await writeFile(join(directory, name), bytes);
    const result = run(["artifact", "--source-id", `source-${index}`, name], directory);
    assert.equal(result.status, 0, result.stderr);
    const output = ArtifactOutputSchema.parse(JSON.parse(result.stdout));
    assert.equal(output.artifact.name, name);
    assert.equal(output.artifact.content, content);
    assert.deepEqual(Buffer.from(output.artifact.content), bytes);
    assert.equal(output.artifact.byteLength, bytes.length);
    assert.equal(output.artifact.hash, hashBytes(bytes));
    assert.equal(output.artifact.timestamp, null);
    assert.equal(output.artifact.type, "unknown");
  }
});

test("CLI keeps source identity independent of equal content hashes", () => {
  const a = run(["artifact", "--source-id", "source-a", fixture]);
  const b = run(["artifact", "--source-id", "source-b", fixture]);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  const first = ArtifactOutputSchema.parse(JSON.parse(a.stdout)).artifact;
  const second = ArtifactOutputSchema.parse(JSON.parse(b.stdout)).artifact;
  assert.equal(first.hash, second.hash);
  assert.notEqual(first.id, second.id);
});

test("CLI rejects invalid arguments with actionable errors and no artifact output", () => {
  assertFailure([], /Expected the artifact command/);
  assertFailure(["prepare", fixture], /Expected the artifact command/);
  assertFailure(["artifact", fixture], /Missing --source-id/);
  assertFailure(["artifact", "--source-id", "bad id", fixture], /ASCII letters/);
  assertFailure(["artifact", "--source-id", "demo"], /exactly one local file/);
  assertFailure(["artifact", "--source-id", "demo", fixture, fixture], /exactly one local file/);
  assertFailure(["artifact", "--source-id", "demo", "-"], /Use ingest for stdin/);
  assertFailure(["artifact", "--source-id", "demo", "--mystery", fixture], /Unknown option/);
  assertFailure(["artifact", "--source-id"], /argument.*missing|requires a value/i);
  assertFailure(["artifact", "--source-id", "a", "--source-id", "b", fixture], /only once/);
});

test("CLI rejects missing paths, directories, empty files, and malformed UTF-8", async (context) => {
  const directory = await temporaryDirectory(context);
  const empty = join(directory, "empty.log");
  const invalid = join(directory, "invalid.log");
  await writeFile(empty, "");
  await writeFile(invalid, Buffer.from([0xc3, 0x28]));
  assertFailure(["artifact", "--source-id", "demo", join(directory, "missing.log")], /ENOENT.*Check the path/);
  assertFailure(["artifact", "--source-id", "demo", directory], /regular.*file/);
  assertFailure(["artifact", "--source-id", "demo", empty], /File is empty/);
  assertFailure(["artifact", "--source-id", "demo", invalid], /not valid UTF-8/);
});

test("CLI enforces its documented inclusive 1 MiB limit", async (context) => {
  const directory = await temporaryDirectory(context);
  const path = join(directory, "boundary.log");
  await writeFile(path, Buffer.alloc(1024 * 1024, 0x61));
  const atLimit = run(["artifact", "--source-id", "boundary", path]);
  assert.equal(atLimit.status, 0, atLimit.stderr);
  assert.equal(ArtifactOutputSchema.parse(JSON.parse(atLimit.stdout)).artifact.byteLength, 1024 * 1024);
  await writeFile(path, Buffer.alloc(1024 * 1024 + 1, 0x61));
  assertFailure(["artifact", "--source-id", "boundary", path], /limit of 1 MiB/);
});

test("CLI help exposes local review and the separate approved-only isolated handoff", () => {
  const result = run(["--help"]);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /reversible reduction and fail-closed validation/);
  assert.match(result.stdout, /preview explicitly starts a fresh local React receipt on 127\.0\.0\.1; browser refresh is read-only/);
  assert.match(result.stdout, /requires a real interactive TTY and exact typed confirmation; no --yes mode/);
  assert.match(result.stdout, /Only the explicit handoff command can invoke Copilot/);
  assert.match(result.stdout, /sends only approved preparedText to a new isolated, tool-denied session/);
  assert.match(result.stdout, /no old conversation, extra prompt, fallback or retries/);
  assert.match(result.stdout, /extract adds a source-verifiable EvidenceLedger/);
  assert.match(result.stdout, /artifact preserves the legacy one-file, unclassified ArtifactOutput JSON contract/);
});
