import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  type UpdateCheckResult,
  type UpdateFileDigest,
  type UpdateManifest,
  type UpdatePackage,
  type UpdateProgress,
  type UpdateSettings,
  UpdateError,
  applyUpdate,
  checkForUpdate,
  compareVersions,
  formatUpdateProgress,
  isUpdateCheckDue,
  isUpdateLocked,
  loadUpdateSettings,
  parseUpdatePackage,
  parseUpdateManifest,
  parseUpdateSettings,
  readInstalledVersion,
  recoverUpdate,
  renderUpdateCheck,
  renderUpdateSettings,
  saveUpdateSettings,
  updateConfirmationPrompt,
} from "../apps/cli/src/updater.ts";

const manifestUrl = "https://updates.invalid/update-manifest.json";
const deltaUrl = "https://updates.invalid/context-overflow-delta.json";
const fullUrl = "https://updates.invalid/context-overflow-full.json";

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function listFiles(root: string, prefix = ""): Promise<UpdateFileDigest[]> {
  const directory = prefix.length === 0 ? root : join(root, ...prefix.split("/"));
  const entries = await readdir(directory, { withFileTypes: true });
  const files: UpdateFileDigest[] = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const path = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await listFiles(root, path));
    else {
      const bytes = await readFile(join(root, ...path.split("/")));
      files.push({ path, sha256: digest(bytes), size: bytes.byteLength });
    }
  }
  return files;
}

async function writeBundle(root: string, version: string, extra: Record<string, string> = {}): Promise<UpdateFileDigest[]> {
  const content: Record<string, string> = {
    "agency.json": "{}\n",
    "mcp.json": "{}\n",
    "plugin.json": `${JSON.stringify({ name: "context-overflow", version })}\n`,
    "package.json": `${JSON.stringify({ name: "context-overflow-local-plugin", version, type: "module" })}\n`,
    "context-overflow": "#!/usr/bin/env sh\nexec node \"$(dirname \"$0\")/runtime/cli.mjs\" \"$@\"\n",
    "context-overflow.cmd": "@echo off\r\nnode \"%~dp0runtime\\cli.mjs\" %*\r\n",
    "runtime/cli.mjs": `export const version = ${JSON.stringify(version)};\n`,
    "runtime/mcp.mjs": "export {};\n",
    "com.github.copilot/extensions/context-overflow/extension.mjs": "export {};\n",
    ...extra,
  };
  await mkdir(root, { recursive: true });
  for (const [path, value] of Object.entries(content)) {
    const target = join(root, ...path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, value);
  }
  const managed = await listFiles(root);
  await writeFile(join(root, "update-state.json"), `${JSON.stringify({
    schemaVersion: 1,
    product: "context-overflow",
    version,
    files: managed,
  }, null, 2)}\n`);
  return listFiles(root);
}

async function packageFiles(root: string, files: readonly UpdateFileDigest[]) {
  return Promise.all(files.map(async (file) => ({
    ...file,
    content: (await readFile(join(root, ...file.path.split("/")))).toString("base64"),
  })));
}

async function fullPackage(root: string, version: string, files: readonly UpdateFileDigest[]): Promise<UpdatePackage> {
  return {
    schemaVersion: 1,
    product: "context-overflow",
    kind: "full",
    toVersion: version,
    files: await packageFiles(root, files),
    delete: [],
  };
}

async function deltaPackage(
  oldRoot: string,
  oldVersion: string,
  newRoot: string,
  newVersion: string,
  newFiles: readonly UpdateFileDigest[],
): Promise<UpdatePackage> {
  const oldFiles = await listFiles(oldRoot);
  const oldByPath = new Map(oldFiles.map((file) => [file.path, file] as const));
  const changed = newFiles.filter((file) => {
    const old = oldByPath.get(file.path);
    return old === undefined || old.sha256 !== file.sha256 || old.size !== file.size;
  });
  const currentPaths = new Set(newFiles.map((file) => file.path));
  return {
    schemaVersion: 1,
    product: "context-overflow",
    kind: "delta",
    fromVersion: oldVersion,
    toVersion: newVersion,
    files: await packageFiles(newRoot, changed),
    delete: oldFiles.map((file) => file.path).filter((path) => !currentPaths.has(path)),
  };
}

function encoded(value: unknown): Uint8Array {
  return Buffer.from(`${JSON.stringify(value)}\n`);
}

function asset(url: string, bytes: Uint8Array) {
  return { url, sha256: digest(bytes), size: bytes.byteLength };
}

function manifest(
  version: string,
  files: readonly UpdateFileDigest[],
  fullBytes: Uint8Array,
  deltaBytes?: Uint8Array,
): UpdateManifest {
  return {
    schemaVersion: 1,
    product: "context-overflow",
    channel: "stable",
    version,
    releasedAt: "2026-09-18T00:00:00.000Z",
    files,
    full: asset(fullUrl, fullBytes),
    deltas: deltaBytes === undefined ? [] : [{ fromVersion: "0.3.0", ...asset(deltaUrl, deltaBytes) }],
  };
}

function settings(overrides: Partial<UpdateSettings> = {}): UpdateSettings {
  return {
    schemaVersion: 1,
    enabled: true,
    channel: "stable",
    intervalHours: 24,
    manifestUrl,
    ...overrides,
  };
}

function response(bytes: Uint8Array, status = 200): Response {
  return new Response(bytes, {
    status,
    headers: { "content-type": "application/json", "content-length": String(bytes.byteLength) },
  });
}

function fetchMap(values: ReadonlyMap<string, Uint8Array>): typeof globalThis.fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const bytes = values.get(url);
    return bytes === undefined ? response(Buffer.from("missing"), 404) : response(bytes);
  }) as typeof globalThis.fetch;
}

async function fixture(context: TestContext) {
  const parent = await mkdtemp(join(tmpdir(), "context-overflow-update-"));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, "context-overflow");
  const target = join(parent, "target");
  const oldFiles = await writeBundle(root, "0.3.0", {
    "payload.txt": "old\n",
    "removed.txt": "remove me\n",
  });
  const newFiles = await writeBundle(target, "0.4.0", {
    "payload.txt": "new\n",
    "added.txt": "added\n",
  });
  return { parent, root, target, oldFiles, newFiles };
}

test("version comparison and scheduled checks distinguish newer, current, preview, and due states", () => {
  assert.equal(compareVersions("0.4.0", "0.3.9"), 1);
  assert.equal(compareVersions("1.0.0-preview.2", "1.0.0-preview.10"), -1);
  assert.equal(compareVersions("1.0.0", "1.0.0-preview.10"), 1);
  assert.equal(isUpdateCheckDue(settings(), new Date("2026-09-18T00:00:00.000Z")), true);
  assert.equal(isUpdateCheckDue(settings({ lastCheckedAt: "2026-09-17T23:00:00.000Z" }), new Date("2026-09-18T00:00:00.000Z")), false);
  assert.equal(isUpdateCheckDue(settings({ enabled: false }), new Date("2026-09-18T00:00:00.000Z")), false);
});

test("update checks validate the manifest and report delta availability", async (context) => {
  const { root, newFiles } = await fixture(context);
  const fullBytes = encoded({ unused: true });
  const deltaBytes = encoded({ unused: true });
  const updateManifest = manifest("0.4.0", newFiles, fullBytes, deltaBytes);
  const result = await checkForUpdate(root, settings(), {
    fetch: fetchMap(new Map([[manifestUrl, encoded(updateManifest)]])),
  });
  assert.equal(result.currentVersion, "0.3.0");
  assert.equal(result.available, true);
  assert.match(renderUpdateCheck(result), /delta package is available/);
  assert.throws(
    () => parseUpdateManifest({ ...updateManifest, full: { ...updateManifest.full, sha256: "bad" } }, manifestUrl),
    (error: unknown) => error instanceof UpdateError && error.code === "invalid-update-metadata",
  );
  await assert.rejects(
    checkForUpdate(root, settings(), {
      fetch: fetchMap(new Map([[manifestUrl, encoded({ ...updateManifest, channel: "preview" })]])),
    }),
    (error: unknown) => error instanceof UpdateError && error.code === "update-channel-mismatch",
  );
});

test("a verified delta updates the complete installed bundle and emits progress", async (context) => {
  const { root, target, newFiles } = await fixture(context);
  const deltaBytes = encoded(await deltaPackage(root, "0.3.0", target, "0.4.0", newFiles));
  const fullBytes = encoded(await fullPackage(target, "0.4.0", newFiles));
  const updateManifest = manifest("0.4.0", newFiles, fullBytes, deltaBytes);
  const checked: UpdateCheckResult = { currentVersion: "0.3.0", manifest: updateManifest, available: true };
  const progress: UpdateProgress[] = [];
  const result = await applyUpdate(root, settings(), {
    checked,
    fetch: fetchMap(new Map([[deltaUrl, deltaBytes], [fullUrl, fullBytes]])),
    onProgress: (item) => progress.push(item),
  });
  assert.deepEqual(result, { previousVersion: "0.3.0", version: "0.4.0", packageKind: "delta" });
  assert.equal(await readInstalledVersion(root), "0.4.0");
  assert.equal(await readFile(join(root, "payload.txt"), "utf8"), "new\n");
  await assert.rejects(readFile(join(root, "removed.txt"), "utf8"), /ENOENT/);
  assert.equal(await readFile(join(root, "added.txt"), "utf8"), "added\n");
  assert.ok(progress.some((item) => item.phase === "staging" && item.packageKind === "delta"));
  assert.ok(progress.some((item) => item.phase === "complete" && item.packageKind === "delta"));
});

test("a bad delta falls back to the verified full package", async (context) => {
  const { root, target, newFiles } = await fixture(context);
  const invalidDelta = encoded({
    ...(await deltaPackage(root, "0.3.0", target, "0.4.0", newFiles)),
    toVersion: "0.5.0",
  });
  const fullBytes = encoded(await fullPackage(target, "0.4.0", newFiles));
  const updateManifest = manifest("0.4.0", newFiles, fullBytes, invalidDelta);
  const progress: UpdateProgress[] = [];
  const result = await applyUpdate(root, settings(), {
    checked: { currentVersion: "0.3.0", manifest: updateManifest, available: true },
    fetch: fetchMap(new Map([[deltaUrl, invalidDelta], [fullUrl, fullBytes]])),
    onProgress: (item) => progress.push(item),
  });
  assert.equal(result?.packageKind, "full");
  assert.equal(await readInstalledVersion(root), "0.4.0");
  assert.ok(progress.some((item) => item.phase === "delta-fallback"));
  assert.ok(progress.some((item) => item.phase === "complete" && item.packageKind === "full"));
});

test("an installation failure restores the previous usable bundle", async (context) => {
  const { root, target, newFiles } = await fixture(context);
  const fullBytes = encoded(await fullPackage(target, "0.4.0", newFiles));
  const updateManifest = manifest("0.4.0", newFiles, fullBytes);
  const progress: UpdateProgress[] = [];
  await assert.rejects(
    applyUpdate(root, settings(), {
      checked: { currentVersion: "0.3.0", manifest: updateManifest, available: true },
      fetch: fetchMap(new Map([[fullUrl, fullBytes]])),
      fault: "after-new-installed",
      onProgress: (item) => progress.push(item),
    }),
    (error: unknown) => error instanceof UpdateError && error.code === "update-install-failed",
  );
  assert.equal(await readInstalledVersion(root), "0.3.0");
  assert.equal(await readFile(join(root, "payload.txt"), "utf8"), "old\n");
  assert.equal((await stat(join(root, "runtime", "cli.mjs"))).isFile(), true);
  assert.ok(progress.some((item) => item.phase === "rollback"));
});

test("a live updater lock prevents concurrent installation", async (context) => {
  const { parent, root, target, newFiles } = await fixture(context);
  const lock = join(parent, `.${basename(root)}.update.lock`);
  await writeFile(lock, `${JSON.stringify({
    schemaVersion: 1,
    product: "context-overflow",
    id: "active-test-lock",
    pid: process.pid,
    startedAt: new Date().toISOString(),
  })}\n`);
  assert.equal(await isUpdateLocked(root), true);
  const fullBytes = encoded(await fullPackage(target, "0.4.0", newFiles));
  const updateManifest = manifest("0.4.0", newFiles, fullBytes);
  await assert.rejects(
    applyUpdate(root, settings(), {
      checked: { currentVersion: "0.3.0", manifest: updateManifest, available: true },
      fetch: fetchMap(new Map([[fullUrl, fullBytes]])),
    }),
    (error: unknown) => error instanceof UpdateError && error.code === "update-in-progress",
  );
  assert.equal(await readInstalledVersion(root), "0.3.0");
});

test("startup recovery rolls an interrupted old-moved transaction back", async (context) => {
  const { parent, root, target } = await fixture(context);
  const name = basename(root);
  const stage = join(parent, `.${name}.update-stage-0.4.0-test`);
  const backup = join(parent, `.${name}.update-backup-test`);
  const journal = join(parent, `.${name}.update-journal.json`);
  await cp(target, stage, { recursive: true });
  await rename(root, backup);
  await writeFile(journal, `${JSON.stringify({
    schemaVersion: 1,
    product: "context-overflow",
    root,
    stage,
    backup,
    targetVersion: "0.4.0",
    state: "old-moved",
  })}\n`);
  assert.equal(await recoverUpdate(root), "rolled-back");
  assert.equal(await readInstalledVersion(root), "0.3.0");
  await assert.rejects(stat(stage), /ENOENT/);
  await assert.rejects(stat(journal), /ENOENT/);
});

test("prepared recovery preserves the only backup when the root was already moved", async (context) => {
  const { parent, root, target } = await fixture(context);
  const name = basename(root);
  const stage = join(parent, `.${name}.update-stage-0.4.0-prepared`);
  const backup = join(parent, `.${name}.update-backup-prepared`);
  const journal = join(parent, `.${name}.update-journal.json`);
  await cp(target, stage, { recursive: true });
  await rename(root, backup);
  await writeFile(journal, `${JSON.stringify({
    schemaVersion: 1,
    product: "context-overflow",
    root,
    stage,
    backup,
    targetVersion: "0.4.0",
    state: "prepared",
  })}\n`);
  assert.equal(await recoverUpdate(root), "rolled-back");
  assert.equal(await readInstalledVersion(root), "0.3.0");
  assert.equal(await readFile(join(root, "payload.txt"), "utf8"), "old\n");
});

test("new-installed recovery keeps a verified update and only finishes cleanup", async (context) => {
  const { parent, root, target } = await fixture(context);
  const name = basename(root);
  const stage = join(parent, `.${name}.update-stage-0.4.0-complete`);
  const backup = join(parent, `.${name}.update-backup-complete`);
  const journal = join(parent, `.${name}.update-journal.json`);
  await rename(root, backup);
  await rename(target, root);
  await writeFile(journal, `${JSON.stringify({
    schemaVersion: 1,
    product: "context-overflow",
    root,
    stage,
    backup,
    targetVersion: "0.4.0",
    state: "new-installed",
  })}\n`);
  assert.equal(await recoverUpdate(root), "completed");
  assert.equal(await readInstalledVersion(root), "0.4.0");
  await assert.rejects(stat(backup), /ENOENT/);
});

test("settings persist explicit preferences and reject unsafe values", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "context-overflow-update-settings-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "updates.json");
  const configured = parseUpdateSettings({
    schemaVersion: 1,
    enabled: false,
    channel: "preview",
    intervalHours: 6,
    manifestUrl: "https://updates.example.test/preview.json",
  });
  await saveUpdateSettings(configured, path);
  assert.deepEqual(await loadUpdateSettings(path), configured);
  assert.match(renderUpdateSettings(configured, path), /Automatic checks: disabled/);
  assert.match(renderUpdateSettings(configured, path), /Channel: preview/);
  assert.throws(
    () => parseUpdateSettings({ ...configured, manifestUrl: "http://updates.example.test/manifest.json" }),
    (error: unknown) => error instanceof UpdateError && error.code === "invalid-update-url",
  );
  assert.throws(
    () => parseUpdateSettings({ ...configured, intervalHours: 0 }),
    (error: unknown) => error instanceof UpdateError && error.code === "invalid-update-settings",
  );
});

test("package paths reject traversal, absolute paths, and case collisions", () => {
  const base = {
    schemaVersion: 1,
    product: "context-overflow",
    kind: "full",
    toVersion: "0.4.0",
    delete: [],
  };
  for (const path of ["../outside", "C:\\outside", "/outside", "runtime\\cli.mjs"]) {
    assert.throws(
      () => parseUpdatePackage({
        ...base,
        files: [{ path, sha256: "0".repeat(64), size: 0, content: "" }],
      }),
      (error: unknown) => error instanceof UpdateError && error.code === "unsafe-update-path",
      path,
    );
  }
  assert.throws(
    () => parseUpdatePackage({
      ...base,
      files: [
        { path: "runtime/cli.mjs", sha256: "0".repeat(64), size: 0, content: "" },
        { path: "Runtime/cli.mjs", sha256: "0".repeat(64), size: 0, content: "" },
      ],
    }),
    (error: unknown) => error instanceof UpdateError && error.code === "invalid-update-package",
  );
});

test("prompts, progress, and download errors are explicit", async (context) => {
  assert.match(updateConfirmationPrompt("0.4.0"), /current installation is retained until verification succeeds/);
  assert.equal(
    formatUpdateProgress({
      phase: "downloading",
      packageKind: "delta",
      receivedBytes: 50,
      totalBytes: 100,
      message: "Downloading delta update package.",
    }),
    "[update] Downloading delta update package. 50%",
  );
  assert.match(
    formatUpdateProgress({ phase: "delta-fallback", packageKind: "delta", message: "delta rejected" }),
    /^\[update\] Warning:/,
  );
  const { root, target, newFiles } = await fixture(context);
  const fullBytes = encoded(await fullPackage(target, "0.4.0", newFiles));
  const updateManifest = manifest("0.4.0", newFiles, fullBytes);
  await assert.rejects(
    applyUpdate(root, settings(), {
      checked: { currentVersion: "0.3.0", manifest: updateManifest, available: true },
      fetch: fetchMap(new Map()),
    }),
    (error: unknown) => error instanceof UpdateError && error.code === "update-download-failed",
  );
  assert.equal(await readInstalledVersion(root), "0.3.0");
});

test("the offline release builder emits full and delta assets consumable by the updater", async (context) => {
  const { parent, root, target } = await fixture(context);
  const output = join(parent, "assets");
  const result = spawnSync(process.execPath, [
    "scripts/build-update-assets.mjs",
    "--current", target,
    "--previous", root,
    "--out", output,
    "--base-url", "https://updates.invalid/releases/v0.4.0/",
    "--released-at", "2026-09-18T00:00:00.000Z",
  ], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const generated = parseUpdateManifest(
    JSON.parse(await readFile(join(output, "update-manifest.json"), "utf8")) as unknown,
    "https://updates.invalid/releases/v0.4.0/update-manifest.json",
  );
  assert.equal(generated.version, "0.4.0");
  assert.equal(generated.deltas[0]?.fromVersion, "0.3.0");
  assert.equal((await stat(join(output, "context-overflow-0.4.0-full.json"))).isFile(), true);
  assert.equal((await stat(join(output, "context-overflow-0.3.0-to-0.4.0.json"))).isFile(), true);
});
