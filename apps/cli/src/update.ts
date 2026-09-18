import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  type UpdateChannel,
  type UpdateCheckResult,
  type UpdateProgress,
  type UpdateSettings,
  UpdateError,
  applyUpdate,
  checkForUpdate,
  findInstalledRoot,
  formatUpdateProgress,
  isUpdateCheckDue,
  isUpdateLocked,
  loadUpdateSettings,
  manifestUrlFor,
  parseUpdateSettings,
  recordUpdateCheck,
  renderUpdateCheck,
  renderUpdateSettings,
  saveUpdateSettings,
  updateSettingsPath,
  updateConfirmationPrompt,
} from "./updater.js";

const UPDATE_HELP = `Context Overflow updates

Usage:
  context-overflow update check [--json]
  context-overflow update apply [--accept <exact-version>] [--json]
  context-overflow update settings [--enabled true|false] [--channel stable|preview]
    [--interval-hours <1-720>] [--manifest-url <https-url>|default] [--json]

Automatic checks only notify. They never install an update without an explicit
interactive confirmation or --accept <exact-version>. Delta packages are preferred;
verification or installation failure falls back safely to the full package.
`;

function writeProgress(progress: UpdateProgress, json: boolean): void {
  if (!json) process.stderr.write(`${formatUpdateProgress(progress)}\n`);
}

function settingsOutput(settings: UpdateSettings, path: string): Record<string, unknown> {
  return {
    kind: "update-settings",
    path,
    enabled: settings.enabled,
    channel: settings.channel,
    intervalHours: settings.intervalHours,
    manifestUrl: manifestUrlFor(settings),
    customManifestUrl: settings.manifestUrl ?? null,
    lastCheckedAt: settings.lastCheckedAt ?? null,
    lastNotifiedVersion: settings.lastNotifiedVersion ?? null,
  };
}

function resultOutput(result: UpdateCheckResult): Record<string, unknown> {
  return {
    kind: "update-check",
    currentVersion: result.currentVersion,
    available: result.available,
    version: result.manifest.version,
    channel: result.manifest.channel,
    releasedAt: result.manifest.releasedAt,
    deltaAvailable: result.manifest.deltas.some((asset) => asset.fromVersion === result.currentVersion),
  };
}

async function installedRoot(): Promise<string> {
  const root = await findInstalledRoot(import.meta.url);
  if (root === null) {
    throw new UpdateError(
      "update-requires-installed-bundle",
      "Updates can only be applied from the built Context Overflow plugin artifact, not a source checkout. Build and install dist/context-overflow first.",
    );
  }
  return root;
}

async function confirmUpdate(version: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await prompt.question(updateConfirmationPrompt(version));
    return /^(?:y|yes)$/i.test(answer.trim());
  } finally {
    prompt.close();
  }
}

function parseBoolean(value: string, name: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new UpdateError("invalid-update-settings", `${name} must be true or false.`);
}

export async function updateCommand(args: string[]): Promise<void> {
  if (args.length === 0 || args[0] === "--help" || args[0] === "help") {
    process.stdout.write(UPDATE_HELP);
    return;
  }
  const action = args[0];
  if (action !== "check" && action !== "apply" && action !== "settings") {
    throw new UpdateError("invalid-update-command", "Expected update check, update apply, or update settings.");
  }
  const { values } = parseArgs({
    args: args.slice(1),
    options: {
      json: { type: "boolean", default: false },
      accept: { type: "string" },
      enabled: { type: "string" },
      channel: { type: "string" },
      "interval-hours": { type: "string" },
      "manifest-url": { type: "string" },
    },
    strict: true,
  });
  const json = values.json === true;
  const path = updateSettingsPath();
  const settings = await loadUpdateSettings(path);
  if (action === "settings") {
    const unsupported = values.accept;
    if (unsupported !== undefined) throw new UpdateError("invalid-update-command", "--accept is only valid with update apply.");
    const channel = values.channel;
    if (channel !== undefined && channel !== "stable" && channel !== "preview") {
      throw new UpdateError("invalid-update-settings", "--channel must be stable or preview.");
    }
    const interval = values["interval-hours"];
    let intervalHours: number | undefined;
    if (interval !== undefined) {
      if (!/^\d+$/.test(interval)) throw new UpdateError("invalid-update-settings", "--interval-hours must be an integer.");
      intervalHours = Number(interval);
    }
    const manifest = values["manifest-url"];
    const next = parseUpdateSettings({
      ...settings,
      ...(values.enabled === undefined ? {} : { enabled: parseBoolean(values.enabled, "--enabled") }),
      ...(channel === undefined ? {} : { channel: channel as UpdateChannel }),
      ...(intervalHours === undefined ? {} : { intervalHours }),
      ...(manifest === undefined
        ? {}
        : manifest === "default"
          ? { manifestUrl: undefined }
          : { manifestUrl: manifest }),
    });
    const changed = values.enabled !== undefined || channel !== undefined || intervalHours !== undefined || manifest !== undefined;
    if (changed) await saveUpdateSettings(next, path);
    process.stdout.write(json
      ? `${JSON.stringify(settingsOutput(next, path), null, 2)}\n`
      : `${renderUpdateSettings(next, path)}\n`);
    return;
  }
  if (values.enabled !== undefined || values.channel !== undefined
    || values["interval-hours"] !== undefined || values["manifest-url"] !== undefined) {
    throw new UpdateError("invalid-update-command", "Update preference options are only valid with update settings.");
  }
  const root = await installedRoot();
  if (await isUpdateLocked(root)) throw new UpdateError("update-in-progress", "Another Context Overflow update is already running.");
  const checked = await checkForUpdate(root, settings, { onProgress: (progress) => writeProgress(progress, json) });
  await recordUpdateCheck(settings, checked, path);
  if (action === "check") {
    if (values.accept !== undefined) throw new UpdateError("invalid-update-command", "--accept is only valid with update apply.");
    process.stdout.write(json
      ? `${JSON.stringify(resultOutput(checked), null, 2)}\n`
      : `${renderUpdateCheck(checked)}\n`);
    return;
  }
  if (!checked.available) {
    process.stdout.write(json
      ? `${JSON.stringify({ ...resultOutput(checked), updated: false }, null, 2)}\n`
      : `${renderUpdateCheck(checked)}\n`);
    return;
  }
  if (values.accept !== undefined && values.accept !== checked.manifest.version) {
    throw new UpdateError(
      "update-confirmation-mismatch",
      `--accept must exactly match the available version ${checked.manifest.version}.`,
    );
  }
  const accepted = values.accept === checked.manifest.version || await confirmUpdate(checked.manifest.version);
  if (!accepted) {
    if (!process.stdin.isTTY || !process.stderr.isTTY) {
      throw new UpdateError(
        "update-confirmation-required",
        `Non-interactive installation requires --accept ${checked.manifest.version}.`,
      );
    }
    process.stdout.write(json
      ? `${JSON.stringify({ ...resultOutput(checked), updated: false, cancelled: true }, null, 2)}\n`
      : "Update cancelled; the installed version was not changed.\n");
    return;
  }
  const result = await applyUpdate(root, settings, {
    checked,
    onProgress: (progress) => writeProgress(progress, json),
  });
  if (result === null) {
    throw new UpdateError("update-changed-during-install", "The available update changed before installation; run update check again.");
  }
  process.stdout.write(json
    ? `${JSON.stringify({ kind: "update-result", updated: true, ...result }, null, 2)}\n`
    : `Updated Context Overflow from ${result.previousVersion} to ${result.version} using the ${result.packageKind} package. Restart the host to load it.\n`);
}

export async function maybeCheckForUpdates(): Promise<void> {
  if (!process.stderr.isTTY || process.env.CONTEXT_OVERFLOW_NO_UPDATE_CHECK === "1") return;
  try {
    const root = await findInstalledRoot(import.meta.url);
    if (root === null || await isUpdateLocked(root)) return;
    const path = updateSettingsPath();
    const settings = await loadUpdateSettings(path);
    const now = new Date();
    if (!isUpdateCheckDue(settings, now)) return;
    const result = await checkForUpdate(root, settings);
    const notify = result.available && settings.lastNotifiedVersion !== result.manifest.version;
    if (notify) {
      process.stderr.write([
        "",
        `[update] Context Overflow ${result.manifest.version} is available (installed: ${result.currentVersion}).`,
        `[update] Run "context-overflow update apply" to install it, or "context-overflow update settings --enabled false" to disable checks.`,
        "",
      ].join("\n"));
    }
    await recordUpdateCheck(settings, result, path, now, notify);
  } catch (error) {
    const message = error instanceof UpdateError ? `[${error.code}] ${error.message}` : error instanceof Error ? error.message : String(error);
    process.stderr.write(`[update] Automatic update check failed: ${message}\n`);
  }
}
