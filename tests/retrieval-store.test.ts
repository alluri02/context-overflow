import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { PREPARATION_LIMITS, RetrievalHandleSchema } from "@context-overflow/core";
import { FileSystemStore, StoreError } from "@context-overflow/retrieval";
import { loadPreparedContext, prepareContext } from "@context-overflow/reducer";
import { temporaryDirectory } from "./cli-helpers.ts";
import { intakeOf } from "./evidence-helpers.ts";

function blobPath(directory: string, handle: string): string {
  return join(directory, "blobs", handle.slice("blob:sha256:".length));
}

test("content addressing deduplicates exact UTF-8 bytes, survives reopening and ignores crash-left temporary files", async (context) => {
  const parent = await temporaryDirectory(context);
  const directory = join(parent, "private-store");
  const store = await FileSystemStore.open(directory);
  const bytes = Buffer.from("\ufeffsynthetic \u{1f600} e\u0301\0\r\nLF\nCR\r");
  const handle = await store.putBlob(bytes);
  assert.equal(handle, `blob:sha256:${createHash("sha256").update(bytes).digest("hex")}`);
  assert.equal(await store.putBlob(bytes), handle);
  assert.deepEqual((await readdir(join(directory, "blobs"))), [handle.slice("blob:sha256:".length)]);
  await writeFile(join(directory, "blobs", "tmp-crash-leftover"), "partial synthetic bytes");
  const reopened = await FileSystemStore.open(directory, { create: false });
  assert.deepEqual(Buffer.from(await reopened.getBlob(handle)), bytes);
  assert.equal((await reopened.getBlob(await reopened.putBlob(new Uint8Array()))).byteLength, 0);
  assert.equal(await readFile(join(directory, ".gitignore"), "utf8"), "*\n");
  if (process.platform !== "win32") {
    assert.equal((await stat(directory)).mode & 0o077, 0);
    assert.equal((await stat(blobPath(directory, handle))).mode & 0o077, 0);
  }
});

test("ordinary Windows 8.3 ancestor aliases resolve to the same pinned store without allowing junction traversal", { skip: process.platform !== "win32" }, async (context) => {
  const directory = join(await temporaryDirectory(context), "Synthetic store with a long directory name");
  const store = await FileSystemStore.open(directory);
  const bytes = Buffer.from("synthetic short-path alias bytes");
  const handle = await store.putBlob(bytes);
  const shortPath = execFileSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference = 'Stop'; $filesystem = New-Object -ComObject Scripting.FileSystemObject; [Console]::Out.Write($filesystem.GetFolder($env:CONTEXT_OVERFLOW_STORE_PATH).ShortPath)",
  ], {
    encoding: "utf8", windowsHide: true, timeout: 15_000,
    env: { ...process.env, CONTEXT_OVERFLOW_STORE_PATH: directory },
  });
  const canonical = await realpath(directory);
  if (shortPath.toLowerCase() === canonical.toLowerCase()) {
    context.skip("This Windows volume does not generate 8.3 directory aliases.");
    return;
  }
  const reopened = await FileSystemStore.open(shortPath, { create: false });
  assert.equal(reopened.directory.toLowerCase(), canonical.toLowerCase());
  assert.deepEqual(Buffer.from(await reopened.getBlob(handle)), bytes);
  const moved = join(await realpath(join(directory, "..")), "original-short-alias-blobs");
  await rename(join(canonical, "blobs"), moved);
  await symlink(moved, join(canonical, "blobs"), "junction");
  await assert.rejects(() => reopened.getBlob(handle), /ordinary directories/);
});

test("custom stores exclude all their raw content from Git as well as the default ignored store", async (context) => {
  const directory = await temporaryDirectory(context);
  execFileSync("git", ["init", "--quiet", directory], { encoding: "utf8", windowsHide: true });
  const root = join(directory, "custom-storage-name");
  const store = await FileSystemStore.open(root);
  const handle = await store.putBlob(Buffer.from("synthetic not-to-be-committed"));
  const path = blobPath(root, handle);
  const ignored = execFileSync("git", ["check-ignore", "--", path], { cwd: directory, encoding: "utf8", windowsHide: true });
  assert.ok(ignored.includes(handle.slice("blob:sha256:".length)));
});

test("atomic concurrent same-content writers publish one complete record without replacing corrupt existing bytes", async (context) => {
  const directory = join(await temporaryDirectory(context), "store");
  const left = await FileSystemStore.open(directory);
  const right = await FileSystemStore.open(directory);
  const bytes = Buffer.from("synthetic atomic bytes\n".repeat(10_000));
  const handles = await Promise.all([left.putBlob(bytes), right.putBlob(bytes), left.putBlob(bytes)]);
  const handle = handles[0];
  assert.ok(handle);
  assert.equal(new Set(handles).size, 1);
  assert.deepEqual(Buffer.from(await right.getBlob(handle)), bytes);
  assert.ok((await readdir(join(directory, "blobs"))).every((name) => !name.startsWith("tmp-")));
  const corrupt = Buffer.from(bytes);
  corrupt[0] = 88;
  await writeFile(blobPath(directory, handle), corrupt);
  await assert.rejects(() => left.putBlob(bytes), (error: unknown) => error instanceof StoreError && error.code === "write-conflict");
  assert.deepEqual(await readFile(blobPath(directory, handle)), corrupt, "Corruption must not be silently repaired.");
  await assert.rejects(() => right.getBlob(handle), /independently requested content hash/);
});

test("strict handles reject traversal, URLs, case changes, NUL and trailing newlines without filesystem interpretation", async (context) => {
  const store = await FileSystemStore.open(join(await temporaryDirectory(context), "store"));
  const valid = await store.putBlob(Buffer.from("synthetic"));
  for (const invalid of [
    "../outside", "..\\outside", "/etc/passwd", "C:\\outside", "https://invalid.example/blob",
    `blob:sha256:${"A".repeat(64)}`, `${valid}\n`, `${valid}\r`, `${valid}\r\n`, `${valid}\0`,
    `${valid}/../../outside`, `${valid}\\..\\outside`, "blob:sha256:%2e%2e%2foutside", `${valid} `,
  ]) {
    assert.equal(RetrievalHandleSchema.safeParse(invalid).success, false);
    for (const operation of [
      () => store.getBlob(invalid),
      () => store.getPackage(invalid),
      () => store.putPackage(invalid, Buffer.from("{}")),
    ]) {
      await assert.rejects(operation, (error: unknown) => error instanceof StoreError && error.code === "invalid-handle");
    }
  }
});

test("missing and partial/corrupt blobs, package records and root hashes fail closed after reopening", async (context) => {
  const directory = join(await temporaryDirectory(context), "store");
  const store = await FileSystemStore.open(directory);
  const result = await prepareContext(intakeOf([{ id: "disk", content: "ERROR synthetic repeat\n".repeat(50) }], "diagnose"), store);
  const omitted = result.document.mappings.find((mapping) => mapping.kind === "omitted");
  assert.ok(omitted?.kind === "omitted");
  const path = blobPath(directory, omitted.retrievalHandle);
  const saved = await readFile(path);
  await rm(path);
  await assert.rejects(() => loadPreparedContext(store, result.caseHandle), (error: unknown) => error instanceof StoreError && error.code === "missing-record");
  await writeFile(path, saved.subarray(0, saved.length - 1));
  const reopened = await FileSystemStore.open(directory, { create: false });
  await assert.rejects(() => loadPreparedContext(reopened, result.caseHandle), /content hash/);
  await writeFile(path, saved);
  const packagePath = join(directory, "packages", `${result.caseHandle.slice("blob:sha256:".length)}.json`);
  const packageBytes = await readFile(packagePath);
  await writeFile(packagePath, '{"schemaVersion":');
  await assert.rejects(() => loadPreparedContext(reopened, result.caseHandle), /not a complete UTF-8 JSON/);
  await writeFile(packagePath, packageBytes);
  await writeFile(blobPath(directory, result.caseHandle), "{}");
  await assert.rejects(() => loadPreparedContext(reopened, result.caseHandle), /content hash/);
});

test("root, ancestor and internal directory junctions/symlinks cannot redirect store access", async (context) => {
  const parent = await temporaryDirectory(context);
  const real = join(parent, "real");
  const store = await FileSystemStore.open(real);
  const handle = await store.putBlob(Buffer.from("synthetic"));
  const alias = join(parent, "alias");
  await symlink(real, alias, "junction");
  await assert.rejects(() => FileSystemStore.open(alias), (error: unknown) => error instanceof StoreError && error.code === "unsafe-path");
  await assert.rejects(() => FileSystemStore.open(join(alias, "must-not-create")), /ordinary directories/);
  await assert.rejects(() => stat(join(real, "must-not-create")), { code: "ENOENT" });
  const moved = join(parent, "original-blobs");
  await rename(join(real, "blobs"), moved);
  await symlink(moved, join(real, "blobs"), "junction");
  await assert.rejects(() => store.getBlob(handle), /ordinary directories/);
  assert.ok((await lstat(join(real, "blobs"))).isSymbolicLink());
});

test("replacing a directory with a different ordinary directory invalidates an already-open store", async (context) => {
  const parent = await temporaryDirectory(context);
  const directory = join(parent, "store");
  const store = await FileSystemStore.open(directory);
  const handle = await store.putBlob(Buffer.from("synthetic"));
  await rename(join(directory, "blobs"), join(parent, "old-blobs"));
  await mkdir(join(directory, "blobs"), { mode: 0o700 });
  await assert.rejects(() => store.getBlob(handle), /directory was replaced/);
});

test("store files cannot be symlinks to content outside the store", async (context) => {
  const parent = await temporaryDirectory(context);
  const directory = join(parent, "store");
  const store = await FileSystemStore.open(directory);
  const bytes = Buffer.from("synthetic outside target");
  const handle = await store.putBlob(bytes);
  const outside = join(parent, "outside.txt");
  await writeFile(outside, bytes);
  await rm(blobPath(directory, handle));
  try {
    await symlink(outside, blobPath(directory, handle), "file");
  } catch (error) {
    if (process.platform === "win32" && error instanceof Error && "code" in error && error.code === "EPERM") {
      context.skip("Windows file symlinks require Developer Mode/elevation; directory junction traversal is tested without it.");
      return;
    }
    throw error;
  }
  await assert.rejects(() => store.getBlob(handle), /not an ordinary file/);
  assert.deepEqual(await readFile(outside), bytes);
});

test("unsafe permissions, missing Git exclusion and record limits surface explicit errors", async (context) => {
  const directory = join(await temporaryDirectory(context), "store");
  const store = await FileSystemStore.open(directory);
  await assert.rejects(() => store.putBlob(new Uint8Array(PREPARATION_LIMITS.maxRootBytes + 1)),
    (error: unknown) => error instanceof StoreError && error.code === "record-limit");
  if (process.platform !== "win32") {
    await chmod(directory, 0o755);
    await assert.rejects(() => store.putBlob(Buffer.from("synthetic")), /private directory/);
    await chmod(directory, 0o700);
  }
  await rm(join(directory, ".gitignore"));
  await assert.rejects(() => FileSystemStore.open(directory, { create: false }), /required local store entry is missing/);
  await writeFile(join(directory, ".gitignore"), "!\n");
  await assert.rejects(() => FileSystemStore.open(directory), /different bytes/);
});
