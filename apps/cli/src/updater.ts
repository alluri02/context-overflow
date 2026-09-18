import { createHash, randomUUID } from "node:crypto";
import {
  access,
  chmod,
  cp,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const UPDATE_PRODUCT = "context-overflow";
export const UPDATE_SCHEMA_VERSION = 1;
export const DEFAULT_UPDATE_INTERVAL_HOURS = 24;
export const DEFAULT_UPDATE_MANIFESTS = Object.freeze({
  stable: "https://github.com/alluri02/context-overflow/releases/latest/download/update-manifest.json",
  preview: "https://github.com/alluri02/context-overflow/releases/latest/download/update-manifest-preview.json",
});

const MAX_MANIFEST_BYTES = 1 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
const PACKAGE_DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const UPDATE_STATE_FILE = "update-state.json";
const REQUIRED_BUNDLE_FILES = Object.freeze([
  "agency.json",
  "mcp.json",
  "package.json",
  "plugin.json",
  "context-overflow",
  "context-overflow.cmd",
  "runtime/cli.mjs",
  "runtime/mcp.mjs",
  "com.github.copilot/extensions/context-overflow/extension.mjs",
  UPDATE_STATE_FILE,
]);

export type UpdateChannel = "stable" | "preview";
export type UpdatePackageKind = "delta" | "full";

export interface UpdateFileDigest {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}

interface UpdateLock {
  readonly schemaVersion: 1;
  readonly product: typeof UPDATE_PRODUCT;
  readonly id: string;
  readonly pid: number;
  readonly startedAt: string;
}

export interface UpdateAsset {
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
}

export interface DeltaUpdateAsset extends UpdateAsset {
  readonly fromVersion: string;
}

export interface UpdateManifest {
  readonly schemaVersion: 1;
  readonly product: typeof UPDATE_PRODUCT;
  readonly channel: UpdateChannel;
  readonly version: string;
  readonly releasedAt: string;
  readonly files: readonly UpdateFileDigest[];
  readonly full: UpdateAsset;
  readonly deltas: readonly DeltaUpdateAsset[];
}

export interface UpdatePackageFile extends UpdateFileDigest {
  readonly content: string;
  readonly executable?: boolean;
}

export interface UpdatePackage {
  readonly schemaVersion: 1;
  readonly product: typeof UPDATE_PRODUCT;
  readonly kind: UpdatePackageKind;
  readonly fromVersion?: string;
  readonly toVersion: string;
  readonly files: readonly UpdatePackageFile[];
  readonly delete: readonly string[];
}

export interface UpdateState {
  readonly schemaVersion: 1;
  readonly product: typeof UPDATE_PRODUCT;
  readonly version: string;
  readonly files: readonly UpdateFileDigest[];
}

export interface UpdateSettings {
  readonly schemaVersion: 1;
  readonly enabled: boolean;
  readonly channel: UpdateChannel;
  readonly intervalHours: number;
  readonly manifestUrl?: string;
  readonly lastCheckedAt?: string;
  readonly lastNotifiedVersion?: string;
}

export interface UpdateCheckResult {
  readonly currentVersion: string;
  readonly manifest: UpdateManifest;
  readonly available: boolean;
}

export interface UpdateProgress {
  readonly phase:
    | "checking"
    | "up-to-date"
    | "available"
    | "downloading"
    | "verifying"
    | "staging"
    | "installing"
    | "rollback"
    | "delta-fallback"
    | "complete"
    | "error";
  readonly message: string;
  readonly packageKind?: UpdatePackageKind;
  readonly receivedBytes?: number;
  readonly totalBytes?: number;
}

export function formatUpdateProgress(progress: UpdateProgress): string {
  if (progress.phase === "downloading" && progress.receivedBytes !== undefined && progress.totalBytes !== undefined) {
    const percent = progress.totalBytes === 0 ? 100 : Math.min(100, Math.floor(progress.receivedBytes * 100 / progress.totalBytes));
    return `[update] ${progress.message} ${percent}%`;
  }
  if (progress.phase === "delta-fallback") return `[update] Warning: ${progress.message}`;
  if (progress.phase === "error") return `[update] Error: ${progress.message}`;
  return `[update] ${progress.message}`;
}

export interface UpdateDependencies {
  readonly fetch?: typeof globalThis.fetch;
  readonly onProgress?: (progress: UpdateProgress) => void;
  readonly fault?: "after-old-moved" | "after-new-installed";
  readonly checked?: UpdateCheckResult;
}

export class UpdateError extends Error {
  override readonly name = "UpdateError";
  readonly code: string;

  constructor(
    code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.code = code;
  }
}

interface TransactionJournal {
  readonly schemaVersion: 1;
  readonly product: typeof UPDATE_PRODUCT;
  readonly root: string;
  readonly stage: string;
  readonly backup: string;
  readonly targetVersion: string;
  readonly state: "prepared" | "old-moved" | "new-installed";
}

interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (number | string)[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(record: Record<string, unknown>, name: string): string {
  const value = record[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new UpdateError("invalid-update-metadata", `${name} must be a non-empty string.`);
  }
  return value;
}

function integerValue(record: Record<string, unknown>, name: string, maximum = Number.MAX_SAFE_INTEGER): number {
  const value = record[name];
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > maximum) {
    throw new UpdateError("invalid-update-metadata", `${name} must be an integer from 0 through ${maximum}.`);
  }
  return value as number;
}

function booleanValue(record: Record<string, unknown>, name: string): boolean {
  const value = record[name];
  if (typeof value !== "boolean") {
    throw new UpdateError("invalid-update-settings", `${name} must be true or false.`);
  }
  return value;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function validateDigest(value: string, field: string): string {
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw new UpdateError("invalid-update-metadata", `${field} must be a lowercase SHA-256 digest.`);
  }
  return value;
}

function parseVersion(value: string): ParsedVersion {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(value);
  if (match === null) {
    throw new UpdateError("invalid-update-version", `Invalid semantic version: ${value}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined
      ? []
      : match[4].split(".").map((part) => /^\d+$/.test(part) ? Number(part) : part),
  };
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (const field of ["major", "minor", "patch"] as const) {
    if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1;
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    if (a.prerelease.length === b.prerelease.length) return 0;
    return a.prerelease.length === 0 ? 1 : -1;
  }
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index++) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    if (typeof leftPart === "number" && typeof rightPart === "string") return -1;
    if (typeof leftPart === "string" && typeof rightPart === "number") return 1;
    if (typeof leftPart === "number" && typeof rightPart === "number") return leftPart < rightPart ? -1 : 1;
    return String(leftPart).localeCompare(String(rightPart)) < 0 ? -1 : 1;
  }
  return 0;
}

function validateRelativePath(value: string, field: string): string {
  if (value.length === 0 || value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    throw new UpdateError("unsafe-update-path", `${field} is not a portable relative path: ${value}`);
  }
  const parts = value.split("/");
  if (parts.some((part) => part.length === 0 || part === "." || part === "..")) {
    throw new UpdateError("unsafe-update-path", `${field} contains an unsafe path segment: ${value}`);
  }
  return value;
}

function localPath(root: string, portablePath: string): string {
  const validated = validateRelativePath(portablePath, "package path");
  const target = resolve(root, ...validated.split("/"));
  const relativeTarget = relative(root, target);
  if (relativeTarget.startsWith(`..${sep}`) || relativeTarget === ".." || isAbsolute(relativeTarget)) {
    throw new UpdateError("unsafe-update-path", `Package path escapes the installation root: ${portablePath}`);
  }
  return target;
}

function validateHttpsUrl(value: string, base?: string): string {
  let parsed: URL;
  try {
    parsed = base === undefined ? new URL(value) : new URL(value, base);
  } catch (error) {
    throw new UpdateError("invalid-update-url", `Invalid update URL: ${value}`, { cause: error });
  }
  if (parsed.protocol !== "https:") {
    throw new UpdateError("invalid-update-url", `Update URLs must use HTTPS: ${parsed.href}`);
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new UpdateError("invalid-update-url", "Update URLs must not contain credentials.");
  }
  return parsed.href;
}

function parseFileDigest(value: unknown, field: string): UpdateFileDigest {
  if (!isRecord(value)) throw new UpdateError("invalid-update-metadata", `${field} must be an object.`);
  return {
    path: validateRelativePath(stringValue(value, "path"), `${field}.path`),
    sha256: validateDigest(stringValue(value, "sha256"), `${field}.sha256`),
    size: integerValue(value, "size", MAX_PACKAGE_BYTES),
  };
}

function uniqueFileDigests(values: unknown, field: string): UpdateFileDigest[] {
  if (!Array.isArray(values)) throw new UpdateError("invalid-update-metadata", `${field} must be an array.`);
  const files = values.map((value, index) => parseFileDigest(value, `${field}[${index}]`));
  const paths = new Set<string>();
  for (const file of files) {
    const portableKey = file.path.toLowerCase();
    if (paths.has(portableKey)) throw new UpdateError("invalid-update-metadata", `${field} contains duplicate or case-colliding path ${file.path}.`);
    paths.add(portableKey);
  }
  return files;
}

function parseAsset(value: unknown, baseUrl: string, field: string): UpdateAsset {
  if (!isRecord(value)) throw new UpdateError("invalid-update-metadata", `${field} must be an object.`);
  return {
    url: validateHttpsUrl(stringValue(value, "url"), baseUrl),
    sha256: validateDigest(stringValue(value, "sha256"), `${field}.sha256`),
    size: integerValue(value, "size", MAX_PACKAGE_BYTES),
  };
}

export function parseUpdateManifest(input: unknown, manifestUrl: string): UpdateManifest {
  if (!isRecord(input)) throw new UpdateError("invalid-update-manifest", "The update manifest must be a JSON object.");
  if (input.schemaVersion !== UPDATE_SCHEMA_VERSION || input.product !== UPDATE_PRODUCT) {
    throw new UpdateError("unsupported-update-manifest", "The update manifest has an unsupported schema or product.");
  }
  const channel = input.channel;
  if (channel !== "stable" && channel !== "preview") {
    throw new UpdateError("invalid-update-manifest", "The update manifest channel must be stable or preview.");
  }
  const version = stringValue(input, "version");
  parseVersion(version);
  const releasedAt = stringValue(input, "releasedAt");
  if (!Number.isFinite(Date.parse(releasedAt))) {
    throw new UpdateError("invalid-update-manifest", "releasedAt must be an ISO-8601 timestamp.");
  }
  const files = uniqueFileDigests(input.files, "files");
  if (!Array.isArray(input.deltas)) throw new UpdateError("invalid-update-manifest", "deltas must be an array.");
  const deltas = input.deltas.map((value, index): DeltaUpdateAsset => {
    if (!isRecord(value)) throw new UpdateError("invalid-update-manifest", `deltas[${index}] must be an object.`);
    const fromVersion = stringValue(value, "fromVersion");
    parseVersion(fromVersion);
    return { ...parseAsset(value, manifestUrl, `deltas[${index}]`), fromVersion };
  });
  const fromVersions = new Set<string>();
  for (const delta of deltas) {
    if (fromVersions.has(delta.fromVersion)) {
      throw new UpdateError("invalid-update-manifest", `Multiple deltas target version ${delta.fromVersion}.`);
    }
    fromVersions.add(delta.fromVersion);
  }
  return {
    schemaVersion: 1,
    product: UPDATE_PRODUCT,
    channel,
    version,
    releasedAt,
    files,
    full: parseAsset(input.full, manifestUrl, "full"),
    deltas,
  };
}

export function parseUpdatePackage(input: unknown): UpdatePackage {
  if (!isRecord(input)) throw new UpdateError("invalid-update-package", "The update package must be a JSON object.");
  if (input.schemaVersion !== UPDATE_SCHEMA_VERSION || input.product !== UPDATE_PRODUCT) {
    throw new UpdateError("unsupported-update-package", "The update package has an unsupported schema or product.");
  }
  if (input.kind !== "delta" && input.kind !== "full") {
    throw new UpdateError("invalid-update-package", "Package kind must be delta or full.");
  }
  const toVersion = stringValue(input, "toVersion");
  parseVersion(toVersion);
  let fromVersion: string | undefined;
  if (input.kind === "delta") {
    fromVersion = stringValue(input, "fromVersion");
    parseVersion(fromVersion);
  } else if (input.fromVersion !== undefined) {
    throw new UpdateError("invalid-update-package", "Full packages must not declare fromVersion.");
  }
  if (!Array.isArray(input.files) || !Array.isArray(input.delete)) {
    throw new UpdateError("invalid-update-package", "Package files and delete must be arrays.");
  }
  const files = input.files.map((value, index): UpdatePackageFile => {
    const digest = parseFileDigest(value, `files[${index}]`);
    if (!isRecord(value) || typeof value.content !== "string") {
      throw new UpdateError("invalid-update-package", `files[${index}].content must be base64 text.`);
    }
    if (value.executable !== undefined && typeof value.executable !== "boolean") {
      throw new UpdateError("invalid-update-package", `files[${index}].executable must be true or false.`);
    }
    return {
      ...digest,
      content: value.content,
      ...(value.executable === true ? { executable: true } : {}),
    };
  });
  const filePaths = new Set<string>();
  for (const file of files) {
    const portableKey = file.path.toLowerCase();
    if (filePaths.has(portableKey)) throw new UpdateError("invalid-update-package", `Duplicate or case-colliding package file ${file.path}.`);
    filePaths.add(portableKey);
  }
  const deleted = input.delete.map((value, index) => {
    if (typeof value !== "string") throw new UpdateError("invalid-update-package", `delete[${index}] must be a string.`);
    return validateRelativePath(value, `delete[${index}]`);
  });
  const deletePaths = new Set<string>();
  for (const path of deleted) {
    const portableKey = path.toLowerCase();
    if (deletePaths.has(portableKey) || filePaths.has(portableKey)) {
      throw new UpdateError("invalid-update-package", `Package path ${path} is duplicated or both written and deleted.`);
    }
    deletePaths.add(portableKey);
  }
  return {
    schemaVersion: 1,
    product: UPDATE_PRODUCT,
    kind: input.kind,
    ...(fromVersion === undefined ? {} : { fromVersion }),
    toVersion,
    files,
    delete: deleted,
  };
}

export function parseUpdateState(input: unknown): UpdateState {
  if (!isRecord(input) || input.schemaVersion !== UPDATE_SCHEMA_VERSION || input.product !== UPDATE_PRODUCT) {
    throw new UpdateError("invalid-installed-update-state", "The installed update state is missing or unsupported.");
  }
  const version = stringValue(input, "version");
  parseVersion(version);
  return {
    schemaVersion: 1,
    product: UPDATE_PRODUCT,
    version,
    files: uniqueFileDigests(input.files, "files"),
  };
}

function defaultSettings(): UpdateSettings {
  return {
    schemaVersion: 1,
    enabled: true,
    channel: "stable",
    intervalHours: DEFAULT_UPDATE_INTERVAL_HOURS,
  };
}

export function updateSettingsPath(environment: NodeJS.ProcessEnv = process.env): string {
  if (environment.CONTEXT_OVERFLOW_UPDATE_CONFIG !== undefined) {
    if (!isAbsolute(environment.CONTEXT_OVERFLOW_UPDATE_CONFIG)) {
      throw new UpdateError("invalid-update-settings-path", "CONTEXT_OVERFLOW_UPDATE_CONFIG must be an absolute path.");
    }
    return resolve(environment.CONTEXT_OVERFLOW_UPDATE_CONFIG);
  }
  const base = process.platform === "win32"
    ? environment.APPDATA ?? join(homedir(), "AppData", "Roaming")
    : environment.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(base, "context-overflow", "updates.json");
}

export function parseUpdateSettings(input: unknown): UpdateSettings {
  if (!isRecord(input) || input.schemaVersion !== UPDATE_SCHEMA_VERSION) {
    throw new UpdateError("invalid-update-settings", "Update settings have an unsupported schema.");
  }
  const channel = input.channel;
  if (channel !== "stable" && channel !== "preview") {
    throw new UpdateError("invalid-update-settings", "channel must be stable or preview.");
  }
  const intervalHours = integerValue(input, "intervalHours", 24 * 30);
  if (intervalHours < 1) throw new UpdateError("invalid-update-settings", "intervalHours must be at least 1.");
  const manifestUrl = input.manifestUrl;
  if (manifestUrl !== undefined && typeof manifestUrl !== "string") {
    throw new UpdateError("invalid-update-settings", "manifestUrl must be an HTTPS URL.");
  }
  const lastCheckedAt = input.lastCheckedAt;
  if (lastCheckedAt !== undefined && (typeof lastCheckedAt !== "string" || !Number.isFinite(Date.parse(lastCheckedAt)))) {
    throw new UpdateError("invalid-update-settings", "lastCheckedAt must be an ISO-8601 timestamp.");
  }
  const lastNotifiedVersion = input.lastNotifiedVersion;
  if (lastNotifiedVersion !== undefined) {
    if (typeof lastNotifiedVersion !== "string") {
      throw new UpdateError("invalid-update-settings", "lastNotifiedVersion must be a semantic version.");
    }
    parseVersion(lastNotifiedVersion);
  }
  return {
    schemaVersion: 1,
    enabled: booleanValue(input, "enabled"),
    channel,
    intervalHours,
    ...(manifestUrl === undefined ? {} : { manifestUrl: validateHttpsUrl(manifestUrl) }),
    ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
    ...(lastNotifiedVersion === undefined ? {} : { lastNotifiedVersion }),
  };
}

export async function loadUpdateSettings(path = updateSettingsPath()): Promise<UpdateSettings> {
  try {
    return parseUpdateSettings(JSON.parse(await readFile(path, "utf8")) as unknown);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return defaultSettings();
    if (error instanceof SyntaxError) {
      throw new UpdateError("invalid-update-settings", `Update settings are not valid JSON: ${path}`, { cause: error });
    }
    throw error;
  }
}

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export async function saveUpdateSettings(settings: UpdateSettings, path = updateSettingsPath()): Promise<void> {
  await writeJsonAtomic(path, parseUpdateSettings(settings));
}

export function manifestUrlFor(settings: UpdateSettings): string {
  return settings.manifestUrl ?? DEFAULT_UPDATE_MANIFESTS[settings.channel];
}

export function renderUpdateSettings(settings: UpdateSettings, path: string): string {
  return [
    "Context Overflow update settings",
    `  Automatic checks: ${settings.enabled ? "enabled" : "disabled"}`,
    `  Channel: ${settings.channel}`,
    `  Check interval: ${settings.intervalHours} hour(s)`,
    `  Manifest: ${manifestUrlFor(settings)}`,
    `  Settings file: ${path}`,
    `  Last checked: ${settings.lastCheckedAt ?? "never"}`,
  ].join("\n");
}

export function renderUpdateCheck(result: UpdateCheckResult): string {
  if (!result.available) return `Context Overflow ${result.currentVersion} is up to date on the ${result.manifest.channel} channel.`;
  const method = result.manifest.deltas.some((asset) => asset.fromVersion === result.currentVersion)
    ? "A delta package is available; the updater will fall back to the full package if needed."
    : "No matching delta is available; the updater will use the full package.";
  return [
    `Context Overflow ${result.manifest.version} is available (installed: ${result.currentVersion}).`,
    method,
    `Run "context-overflow update apply" to review and install it.`,
  ].join("\n");
}

export function updateConfirmationPrompt(version: string): string {
  return `Install Context Overflow ${version}? The current installation is retained until verification succeeds. [y/N] `;
}

export function isUpdateCheckDue(settings: UpdateSettings, now = new Date()): boolean {
  if (!settings.enabled) return false;
  if (settings.lastCheckedAt === undefined) return true;
  return now.getTime() - Date.parse(settings.lastCheckedAt) >= settings.intervalHours * 60 * 60 * 1000;
}

async function readBoundedResponse(response: Response, maximum: number, onChunk?: (received: number) => void): Promise<Uint8Array> {
  if (!response.ok) {
    throw new UpdateError("update-download-failed", `Update server returned HTTP ${response.status} ${response.statusText}.`);
  }
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum)) {
    throw new UpdateError("update-download-too-large", `Update response exceeds the ${maximum}-byte limit.`);
  }
  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maximum) throw new UpdateError("update-download-too-large", `Update response exceeds the ${maximum}-byte limit.`);
    onChunk?.(bytes.byteLength);
    return bytes;
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = response.body.getReader();
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    length += result.value.byteLength;
    if (length > maximum) {
      await reader.cancel();
      throw new UpdateError("update-download-too-large", `Update response exceeds the ${maximum}-byte limit.`);
    }
    chunks.push(result.value);
    onChunk?.(length);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function fetchJson(
  url: string,
  maximum: number,
  fetchImplementation: typeof globalThis.fetch,
  signal?: AbortSignal,
): Promise<{ readonly bytes: Uint8Array; readonly value: unknown }> {
  let response: Response;
  try {
    response = await fetchImplementation(url, {
      headers: { accept: "application/json", "user-agent": "context-overflow-updater" },
      redirect: "follow",
      signal,
    });
  } catch (error) {
    throw new UpdateError("update-network-failed", `Could not reach the update server: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (response.url.length > 0 && new URL(response.url).protocol !== "https:") {
    throw new UpdateError("invalid-update-url", `The update server redirected to a non-HTTPS URL: ${response.url}`);
  }
  const bytes = await readBoundedResponse(response, maximum);
  try {
    return { bytes, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown };
  } catch (error) {
    throw new UpdateError("invalid-update-json", "The update server returned invalid UTF-8 JSON.", { cause: error });
  }
}

export async function readInstalledVersion(root: string): Promise<string> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as unknown;
  } catch (error) {
    throw new UpdateError("invalid-installation", `Cannot read the installed bundle manifest at ${root}.`, { cause: error });
  }
  if (!isRecord(manifest) || manifest.name !== "context-overflow-local-plugin" || typeof manifest.version !== "string") {
    throw new UpdateError("invalid-installation", `${root} is not an installed Context Overflow bundle.`);
  }
  parseVersion(manifest.version);
  return manifest.version;
}

export async function findInstalledRoot(moduleUrl: string, environment: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const override = environment.CONTEXT_OVERFLOW_INSTALL_ROOT;
  if (override !== undefined) {
    if (!isAbsolute(override)) {
      throw new UpdateError("invalid-installation", "CONTEXT_OVERFLOW_INSTALL_ROOT must be absolute.");
    }
    const root = resolve(override);
    await readInstalledVersion(root);
    return root;
  }
  let directory = dirname(fileURLToPath(moduleUrl));
  for (let depth = 0; depth < 4; depth++) {
    try {
      await readInstalledVersion(directory);
      return directory;
    } catch (error) {
      if (!(error instanceof UpdateError) || error.code !== "invalid-installation") throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return null;
}

export async function checkForUpdate(
  root: string,
  settings: UpdateSettings,
  dependencies: UpdateDependencies = {},
): Promise<UpdateCheckResult> {
  dependencies.onProgress?.({ phase: "checking", message: `Checking the ${settings.channel} channel for updates.` });
  const currentVersion = await readInstalledVersion(root);
  const manifestUrl = manifestUrlFor(settings);
  const { value } = await fetchJson(
    manifestUrl,
    MAX_MANIFEST_BYTES,
    dependencies.fetch ?? globalThis.fetch,
    AbortSignal.timeout(10_000),
  );
  const manifest = parseUpdateManifest(value, manifestUrl);
  if (manifest.channel !== settings.channel) {
    throw new UpdateError("update-channel-mismatch", `The ${settings.channel} channel returned a ${manifest.channel} manifest.`);
  }
  const available = compareVersions(manifest.version, currentVersion) > 0;
  dependencies.onProgress?.(available
    ? { phase: "available", message: `Context Overflow ${manifest.version} is available; ${currentVersion} is installed.` }
    : { phase: "up-to-date", message: `Context Overflow ${currentVersion} is up to date.` });
  return { currentVersion, manifest, available };
}

async function downloadPackage(
  asset: UpdateAsset,
  kind: UpdatePackageKind,
  dependencies: UpdateDependencies,
): Promise<UpdatePackage> {
  const total = asset.size;
  dependencies.onProgress?.({
    phase: "downloading",
    packageKind: kind,
    receivedBytes: 0,
    totalBytes: total,
    message: `Downloading ${kind} update package.`,
  });
  let response: Response;
  try {
    response = await (dependencies.fetch ?? globalThis.fetch)(asset.url, {
      headers: { accept: "application/json", "user-agent": "context-overflow-updater" },
      redirect: "follow",
      signal: AbortSignal.timeout(PACKAGE_DOWNLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    throw new UpdateError("update-network-failed", `Could not download the ${kind} update package: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (response.url.length > 0 && new URL(response.url).protocol !== "https:") {
    throw new UpdateError("invalid-update-url", `The ${kind} package redirected to a non-HTTPS URL: ${response.url}`);
  }
  let bytes: Uint8Array;
  try {
    bytes = await readBoundedResponse(response, MAX_PACKAGE_BYTES, (received) => {
      dependencies.onProgress?.({
        phase: "downloading",
        packageKind: kind,
        receivedBytes: received,
        totalBytes: total,
        message: `Downloading ${kind} update package (${received}/${total} bytes).`,
      });
    });
  } catch (error) {
    if (error instanceof UpdateError) throw error;
    throw new UpdateError(
      "update-network-failed",
      `The ${kind} update package download was interrupted: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (bytes.byteLength !== asset.size) {
    throw new UpdateError("update-size-mismatch", `The ${kind} package was ${bytes.byteLength} bytes; expected ${asset.size}.`);
  }
  if (sha256(bytes) !== asset.sha256) {
    throw new UpdateError("update-integrity-failed", `The ${kind} package SHA-256 did not match the release manifest.`);
  }
  dependencies.onProgress?.({ phase: "verifying", packageKind: kind, message: `Verified the ${kind} package SHA-256.` });
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch (error) {
    throw new UpdateError("invalid-update-package", `The ${kind} package is not valid UTF-8 JSON.`, { cause: error });
  }
  return parseUpdatePackage(parsed);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

async function listTree(root: string, prefix = ""): Promise<UpdateFileDigest[]> {
  const directory = prefix.length === 0 ? root : localPath(root, prefix);
  const entries = await readdir(directory, { withFileTypes: true });
  const files: UpdateFileDigest[] = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const path = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      throw new UpdateError("invalid-update-tree", `Update trees must not contain symbolic links: ${path}`);
    }
    if (entry.isDirectory()) {
      files.push(...await listTree(root, path));
      continue;
    }
    if (!entry.isFile()) {
      throw new UpdateError("invalid-update-tree", `Update trees must contain only ordinary files: ${path}`);
    }
    const bytes = await readFile(localPath(root, path));
    files.push({ path, sha256: sha256(bytes), size: bytes.byteLength });
  }
  return files;
}

function compareFileLists(actual: readonly UpdateFileDigest[], expected: readonly UpdateFileDigest[], label: string): void {
  const actualMap = new Map(actual.map((file) => [file.path, file] as const));
  const expectedMap = new Map(expected.map((file) => [file.path, file] as const));
  for (const [path, file] of expectedMap) {
    const found = actualMap.get(path);
    if (found === undefined) throw new UpdateError("update-tree-invalid", `${label} is missing ${path}.`);
    if (found.size !== file.size || found.sha256 !== file.sha256) {
      throw new UpdateError("update-tree-invalid", `${label} has an unexpected digest or size for ${path}.`);
    }
  }
  for (const path of actualMap.keys()) {
    if (!expectedMap.has(path)) throw new UpdateError("update-tree-invalid", `${label} contains unexpected file ${path}.`);
  }
}

export async function validateInstalledTree(
  root: string,
  version: string,
  expectedFiles: readonly UpdateFileDigest[],
): Promise<void> {
  if (await readInstalledVersion(root) !== version) {
    throw new UpdateError("update-version-mismatch", `The staged bundle does not report target version ${version}.`);
  }
  for (const path of REQUIRED_BUNDLE_FILES) {
    const metadata = await stat(localPath(root, path)).catch((error: unknown) => {
      throw new UpdateError("update-tree-invalid", `The staged bundle is missing required file ${path}.`, { cause: error });
    });
    if (!metadata.isFile()) throw new UpdateError("update-tree-invalid", `Required bundle path ${path} is not a file.`);
  }
  const actual = await listTree(root);
  compareFileLists(actual, expectedFiles, "The staged bundle");
  const state = parseUpdateState(JSON.parse(await readFile(join(root, UPDATE_STATE_FILE), "utf8")) as unknown);
  if (state.version !== version) throw new UpdateError("update-version-mismatch", "update-state.json does not match the target version.");
  compareFileLists(
    actual.filter((file) => file.path !== UPDATE_STATE_FILE),
    state.files,
    "update-state.json",
  );
}

async function materializePackage(
  root: string,
  stage: string,
  currentVersion: string,
  manifest: UpdateManifest,
  updatePackage: UpdatePackage,
  dependencies: UpdateDependencies,
): Promise<void> {
  if (updatePackage.toVersion !== manifest.version) {
    throw new UpdateError("update-version-mismatch", `Package target ${updatePackage.toVersion} does not match manifest ${manifest.version}.`);
  }
  if (updatePackage.kind === "delta" && updatePackage.fromVersion !== currentVersion) {
    throw new UpdateError("update-version-mismatch", `Delta starts at ${updatePackage.fromVersion ?? "unknown"}, not installed ${currentVersion}.`);
  }
  await rm(stage, { recursive: true, force: true });
  if (updatePackage.kind === "delta") {
    await cp(root, stage, { recursive: true, errorOnExist: true, force: false });
  } else {
    await mkdir(stage, { recursive: false });
  }
  dependencies.onProgress?.({
    phase: "staging",
    packageKind: updatePackage.kind,
    message: `Staging the ${updatePackage.kind} update without changing the active installation.`,
  });
  for (const path of updatePackage.delete) {
    await rm(localPath(stage, path), { recursive: true, force: true });
  }
  for (const file of updatePackage.files) {
    let bytes: Buffer;
    try {
      bytes = Buffer.from(file.content, "base64");
    } catch (error) {
      throw new UpdateError("invalid-update-package", `Package file ${file.path} is not valid base64.`, { cause: error });
    }
    if (bytes.toString("base64").replace(/=+$/, "") !== file.content.replace(/=+$/, "")) {
      throw new UpdateError("invalid-update-package", `Package file ${file.path} is not canonical base64.`);
    }
    if (bytes.byteLength !== file.size || sha256(bytes) !== file.sha256) {
      throw new UpdateError("update-integrity-failed", `Package file ${file.path} failed its size or SHA-256 check.`);
    }
    const target = localPath(stage, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: "w", mode: file.executable === true ? 0o755 : 0o644 });
    if (file.executable === true && process.platform !== "win32") await chmod(target, 0o755);
  }
  await validateInstalledTree(stage, manifest.version, manifest.files);
}

function transactionLocations(root: string, targetVersion: string): {
  readonly journal: string;
  readonly stage: string;
  readonly backup: string;
} {
  const parent = dirname(root);
  const name = basename(root);
  const id = randomUUID();
  return {
    journal: join(parent, `.${name}.update-journal.json`),
    stage: join(parent, `.${name}.update-stage-${targetVersion}-${id}`),
    backup: join(parent, `.${name}.update-backup-${id}`),
  };
}

function parseJournal(input: unknown, expectedRoot: string): TransactionJournal {
  if (!isRecord(input) || input.schemaVersion !== 1 || input.product !== UPDATE_PRODUCT) {
    throw new UpdateError("invalid-update-journal", "The update recovery journal is invalid.");
  }
  const root = stringValue(input, "root");
  const stage = stringValue(input, "stage");
  const backup = stringValue(input, "backup");
  const targetVersion = stringValue(input, "targetVersion");
  const state = input.state;
  const parent = dirname(expectedRoot);
  const name = basename(expectedRoot);
  if (root !== expectedRoot || !isAbsolute(stage) || !isAbsolute(backup)
    || dirname(stage) !== parent || dirname(backup) !== parent
    || !basename(stage).startsWith(`.${name}.update-stage-`)
    || !basename(backup).startsWith(`.${name}.update-backup-`)
    || (state !== "prepared" && state !== "old-moved" && state !== "new-installed")) {
    throw new UpdateError("invalid-update-journal", "The update recovery journal does not match this installation.");
  }
  parseVersion(targetVersion);
  return {
    schemaVersion: 1,
    product: UPDATE_PRODUCT,
    root,
    stage,
    backup,
    targetVersion,
    state,
  };
}

function journalPath(root: string): string {
  return join(dirname(root), `.${basename(root)}.update-journal.json`);
}

function lockPath(root: string): string {
  return join(dirname(root), `.${basename(root)}.update.lock`);
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

async function readUpdateLock(path: string): Promise<UpdateLock | null> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as unknown;
    if (!isRecord(value) || value.schemaVersion !== 1 || value.product !== UPDATE_PRODUCT
      || typeof value.id !== "string" || !Number.isSafeInteger(value.pid) || (value.pid as number) <= 0
      || typeof value.startedAt !== "string" || !Number.isFinite(Date.parse(value.startedAt))) {
      return null;
    }
    return {
      schemaVersion: 1,
      product: UPDATE_PRODUCT,
      id: value.id,
      pid: value.pid as number,
      startedAt: value.startedAt,
    };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    return null;
  }
}

export async function isUpdateLocked(root: string): Promise<boolean> {
  const lock = await readUpdateLock(lockPath(root));
  return lock !== null && processIsAlive(lock.pid);
}

async function acquireUpdateLock(root: string): Promise<() => Promise<void>> {
  const path = lockPath(root);
  const lock: UpdateLock = {
    schemaVersion: 1,
    product: UPDATE_PRODUCT,
    id: randomUUID(),
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(lock)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      return async () => {
        const current = await readUpdateLock(path);
        if (current?.id === lock.id) await rm(path, { force: true });
      };
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error)) throw error;
      if (error.code === "EACCES" || error.code === "EPERM" || error.code === "EROFS") {
        throw new UpdateError("update-requires-write-access", `The updater cannot write to ${dirname(root)}.`, { cause: error });
      }
      if (error.code !== "EEXIST") throw error;
      const current = await readUpdateLock(path);
      if (current !== null && processIsAlive(current.pid)) {
        throw new UpdateError("update-in-progress", `Another Context Overflow update is already running (process ${current.pid}).`);
      }
      if (current === null) {
        const metadata = await stat(path).catch(() => null);
        if (metadata !== null && Date.now() - metadata.mtimeMs < 6 * 60 * 60 * 1000) {
          throw new UpdateError("update-in-progress", "Another Context Overflow updater is creating the installation lock.");
        }
      }
      await rm(path, { force: true });
    }
  }
  throw new UpdateError("update-in-progress", "Another Context Overflow update acquired the installation lock.");
}

async function writeJournal(path: string, journal: TransactionJournal): Promise<void> {
  await writeJsonAtomic(path, journal);
}

async function restoreBackup(root: string, backup: string): Promise<void> {
  if (!await pathExists(backup)) {
    if (await pathExists(root)) return;
    throw new UpdateError("update-recovery-failed", `The installation and its rollback backup are both missing: ${root}`);
  }
  if (await pathExists(root)) await rm(root, { recursive: true, force: true });
  try {
    await rename(backup, root);
  } catch (renameError) {
    try {
      await cp(backup, root, { recursive: true, errorOnExist: true, force: false });
      await rm(backup, { recursive: true, force: true });
    } catch (copyError) {
      throw new UpdateError(
        "update-recovery-failed",
        `Could not restore the previous installation from ${backup}.`,
        { cause: new AggregateError([renameError, copyError]) },
      );
    }
  }
}

export async function recoverUpdate(root: string, dependencies: UpdateDependencies = {}): Promise<"none" | "cleaned" | "rolled-back" | "completed"> {
  const path = journalPath(root);
  let journal: TransactionJournal;
  try {
    journal = parseJournal(JSON.parse(await readFile(path, "utf8")) as unknown, root);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "none";
    if (error instanceof SyntaxError) throw new UpdateError("invalid-update-journal", `The update recovery journal is invalid JSON: ${path}`, { cause: error });
    throw error;
  }
  if (journal.state === "prepared") {
    if (!await pathExists(root) && await pathExists(journal.backup)) {
      dependencies.onProgress?.({ phase: "rollback", message: "Recovering the previous installation from an interrupted update." });
      await restoreBackup(root, journal.backup);
      await rm(journal.stage, { recursive: true, force: true });
      await rm(path, { force: true });
      return "rolled-back";
    }
    await rm(journal.stage, { recursive: true, force: true });
    await rm(journal.backup, { recursive: true, force: true });
    await rm(path, { force: true });
    return "cleaned";
  }
  if (journal.state === "new-installed") {
    try {
      const state = parseUpdateState(JSON.parse(await readFile(join(root, UPDATE_STATE_FILE), "utf8")) as unknown);
      if (state.version === journal.targetVersion) {
        const actual = await listTree(root);
        compareFileLists(actual.filter((file) => file.path !== UPDATE_STATE_FILE), state.files, "Recovered update-state.json");
        for (const required of REQUIRED_BUNDLE_FILES) {
          if (!actual.some((file) => file.path === required)) {
            throw new UpdateError("update-tree-invalid", `Recovered installation is missing ${required}.`);
          }
        }
        await rm(journal.backup, { recursive: true, force: true });
        await rm(journal.stage, { recursive: true, force: true });
        await rm(path, { force: true });
        return "completed";
      }
    } catch {
      // A broken or incomplete new tree is rolled back below.
    }
  }
  dependencies.onProgress?.({ phase: "rollback", message: "Recovering the previous installation from an interrupted update." });
  await restoreBackup(root, journal.backup);
  await rm(journal.stage, { recursive: true, force: true });
  await rm(path, { force: true });
  return "rolled-back";
}

async function installStagedTree(
  root: string,
  stage: string,
  backup: string,
  journal: string,
  manifest: UpdateManifest,
  dependencies: UpdateDependencies,
): Promise<void> {
  const base: Omit<TransactionJournal, "state"> = {
    schemaVersion: 1,
    product: UPDATE_PRODUCT,
    root,
    stage,
    backup,
    targetVersion: manifest.version,
  };
  await writeJournal(journal, { ...base, state: "prepared" });
  dependencies.onProgress?.({ phase: "installing", message: "Switching to the verified update; the current installation is retained as a rollback backup." });
  const currentDirectory = resolve(process.cwd());
  const insideRoot = currentDirectory === root || currentDirectory.startsWith(`${root}${sep}`);
  if (insideRoot) process.chdir(dirname(root));
  try {
    await writeJournal(journal, { ...base, state: "old-moved" });
    await rename(root, backup);
    if (dependencies.fault === "after-old-moved") throw new Error("Injected failure after moving the previous installation.");
    await rename(stage, root);
    await writeJournal(journal, { ...base, state: "new-installed" });
    if (dependencies.fault === "after-new-installed") throw new Error("Injected failure after installing the new tree.");
    await validateInstalledTree(root, manifest.version, manifest.files);
  } catch (error) {
    dependencies.onProgress?.({ phase: "rollback", message: "Update installation failed; restoring the previous verified installation." });
    await restoreBackup(root, backup);
    await rm(stage, { recursive: true, force: true });
    await rm(journal, { force: true });
    throw new UpdateError("update-install-failed", "The update failed and the previous installation was restored.", { cause: error });
  } finally {
    if (insideRoot) {
      try {
        process.chdir(currentDirectory);
      } catch {
        process.chdir(dirname(root));
      }
    }
  }
  try {
    await rm(backup, { recursive: true, force: true });
    await rm(journal, { force: true });
  } catch {
    // The verified new installation remains active. A later recovery pass completes cleanup.
  }
}

async function tryPackage(
  root: string,
  currentVersion: string,
  manifest: UpdateManifest,
  asset: UpdateAsset,
  kind: UpdatePackageKind,
  dependencies: UpdateDependencies,
): Promise<void> {
  const updatePackage = await downloadPackage(asset, kind, dependencies);
  if (updatePackage.kind !== kind) {
    throw new UpdateError("invalid-update-package", `Expected a ${kind} package but received ${updatePackage.kind}.`);
  }
  const locations = transactionLocations(root, manifest.version);
  try {
    await materializePackage(root, locations.stage, currentVersion, manifest, updatePackage, dependencies);
    await installStagedTree(root, locations.stage, locations.backup, locations.journal, manifest, dependencies);
  } catch (error) {
    if (!await pathExists(locations.journal)) {
      await rm(locations.stage, { recursive: true, force: true });
    }
    throw error;
  }
}

export async function applyUpdate(
  root: string,
  settings: UpdateSettings,
  dependencies: UpdateDependencies = {},
): Promise<{ readonly previousVersion: string; readonly version: string; readonly packageKind: UpdatePackageKind } | null> {
  const release = await acquireUpdateLock(root);
  try {
    await recoverUpdate(root, dependencies);
    const checked = dependencies.checked ?? await checkForUpdate(root, settings, dependencies);
    const installedVersion = await readInstalledVersion(root);
    if (installedVersion !== checked.currentVersion) {
      throw new UpdateError(
        "update-changed-during-install",
        `The installed version changed from ${checked.currentVersion} to ${installedVersion}; run update check again.`,
      );
    }
    if (!checked.available) return null;
    const delta = checked.manifest.deltas.find((asset) => asset.fromVersion === checked.currentVersion);
    if (delta !== undefined) {
      try {
        await tryPackage(root, checked.currentVersion, checked.manifest, delta, "delta", dependencies);
        dependencies.onProgress?.({ phase: "complete", packageKind: "delta", message: `Updated Context Overflow to ${checked.manifest.version} with a delta package.` });
        return { previousVersion: checked.currentVersion, version: checked.manifest.version, packageKind: "delta" };
      } catch (error) {
        if (error instanceof UpdateError && error.code === "update-recovery-failed") throw error;
        dependencies.onProgress?.({
          phase: "delta-fallback",
          packageKind: "delta",
          message: `Delta update failed safely (${error instanceof Error ? error.message : String(error)}); falling back to the full package.`,
        });
      }
    }
    try {
      await tryPackage(root, checked.currentVersion, checked.manifest, checked.manifest.full, "full", dependencies);
      dependencies.onProgress?.({ phase: "complete", packageKind: "full", message: `Updated Context Overflow to ${checked.manifest.version} with the full package.` });
      return { previousVersion: checked.currentVersion, version: checked.manifest.version, packageKind: "full" };
    } catch (error) {
      dependencies.onProgress?.({ phase: "error", packageKind: "full", message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  } catch (error) {
    if (error instanceof UpdateError) throw error;
    throw new UpdateError(
      "update-operation-failed",
      `The update could not be completed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  } finally {
    await release().catch(() => {});
  }
}

export async function recordUpdateCheck(
  settings: UpdateSettings,
  result: UpdateCheckResult,
  settingsPath: string,
  now = new Date(),
  notified = false,
): Promise<UpdateSettings> {
  const updated: UpdateSettings = {
    ...settings,
    lastCheckedAt: now.toISOString(),
    ...(result.available && notified ? { lastNotifiedVersion: result.manifest.version } : {}),
  };
  await saveUpdateSettings(updated, settingsPath);
  return updated;
}
