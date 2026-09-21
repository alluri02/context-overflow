import { homedir } from "node:os";
import { constants } from "node:fs";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { LocalFileScope } from "@context-overflow/intake";
import { PluginError } from "./errors.js";

const AbsolutePathSchema = z.string().min(1).max(4096).refine(
  (path) => isAbsolute(path) && !path.includes("\0") && !path.startsWith("\\\\"),
  "Use an absolute ordinary local path.",
);

export const LocalTelemetryConfigSchema = z.strictObject({
  schemaVersion: z.literal(1),
  enabled: z.boolean(),
  auditRoot: AbsolutePathSchema,
  host: z.enum(["copilot", "agency-copilot"]),
});
export type LocalTelemetryConfig = z.infer<typeof LocalTelemetryConfigSchema>;
const MAX_TELEMETRY_CONFIG_BYTES = 16 * 1024;

export interface LocalTelemetryPathsOptions {
  platform?: NodeJS.Platform;
  environment?: NodeJS.ProcessEnv;
  home?: string;
}

export function localTelemetryPaths(options: LocalTelemetryPathsOptions = {}): {
  configPath: string;
  defaultAuditRoot: string;
} {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? process.env;
  const home = options.home ?? homedir();
  if (platform === "win32") {
    const localAppData = environment.LOCALAPPDATA ?? join(home, "AppData", "Local");
    const directory = join(localAppData, "ContextOverflow");
    return {
      configPath: join(directory, "telemetry.json"),
      defaultAuditRoot: join(directory, "telemetry"),
    };
  }
  const configDirectory = environment.XDG_CONFIG_HOME ?? join(home, ".config");
  const stateDirectory = environment.XDG_STATE_HOME ?? join(home, ".local", "state");
  return {
    configPath: join(configDirectory, "context-overflow", "telemetry.json"),
    defaultAuditRoot: join(stateDirectory, "context-overflow", "telemetry"),
  };
}

function isCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function writeProtectiveIgnore(auditRoot: string): Promise<void> {
  await mkdir(auditRoot, { recursive: true, mode: 0o700 });
  const scope = await LocalFileScope.open(auditRoot);
  try {
    await writeFile(join(scope.directory, ".gitignore"), "*\n!.gitignore\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!isCode(error, "EEXIST")) throw error;
    await scope.file(".gitignore");
  }
}

export async function readLocalTelemetryConfig(
  options: LocalTelemetryPathsOptions = {},
): Promise<LocalTelemetryConfig | null> {
  const { configPath } = localTelemetryPaths(options);
  let input: string;
  try {
    const directory = await LocalFileScope.open(dirname(configPath));
    const selected = await directory.file(basename(configPath));
    if (Number(selected.stat.size) > MAX_TELEMETRY_CONFIG_BYTES) {
      throw new PluginError("invalid-telemetry-config", "The local telemetry configuration exceeds 16 KiB.");
    }
    input = await readFile(selected.path, "utf8");
  } catch (error) {
    if (isCode(error, "ENOENT")) return null;
    if (error instanceof PluginError) throw error;
    throw new PluginError("telemetry-config-unavailable", "The local telemetry configuration could not be read.", { cause: error });
  }
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch (error) {
    throw new PluginError("invalid-telemetry-config", "The local telemetry configuration must be one complete JSON object.", { cause: error });
  }
  const parsed = LocalTelemetryConfigSchema.safeParse(value);
  if (!parsed.success) {
    throw new PluginError("invalid-telemetry-config", "The local telemetry configuration has invalid or unsupported fields.", { cause: parsed.error });
  }
  return parsed.data;
}

export async function configureLocalTelemetry(
  input: { auditRoot?: string; host?: LocalTelemetryConfig["host"]; enabled?: boolean } = {},
  options: LocalTelemetryPathsOptions = {},
): Promise<{ configPath: string; config: LocalTelemetryConfig }> {
  const paths = localTelemetryPaths(options);
  const existing = await readLocalTelemetryConfig(options);
  const parsed = LocalTelemetryConfigSchema.safeParse({
    schemaVersion: 1,
    enabled: input.enabled ?? true,
    auditRoot: input.auditRoot ?? existing?.auditRoot ?? paths.defaultAuditRoot,
    host: input.host ?? existing?.host ?? "copilot",
  });
  if (!parsed.success) {
    throw new PluginError(
      "invalid-telemetry-config",
      "Use an absolute ordinary audit root and a host of copilot or agency-copilot.",
      { cause: parsed.error },
    );
  }
  const config = parsed.data;
  await mkdir(dirname(paths.configPath), { recursive: true, mode: 0o700 });
  if (config.enabled) await writeProtectiveIgnore(config.auditRoot);
  const directory = await LocalFileScope.open(dirname(paths.configPath));
  let handle: FileHandle;
  try {
    handle = await open(
      join(directory.directory, basename(paths.configPath)),
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
  } catch (error) {
    throw new PluginError("telemetry-config-unavailable", "The local telemetry configuration could not be written.", { cause: error });
  }
  try {
    if (!(await handle.stat()).isFile()) {
      throw new PluginError("telemetry-config-unavailable", "The local telemetry configuration path is not an ordinary file.");
    }
    await handle.writeFile(`${JSON.stringify(config, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  return { configPath: paths.configPath, config };
}

export async function resolveAutomaticPasteTelemetryConfig(
  options: LocalTelemetryPathsOptions = {},
): Promise<Pick<LocalTelemetryConfig, "auditRoot" | "host"> | null> {
  const environment = options.environment ?? process.env;
  const legacyRoot = environment.CONTEXT_OVERFLOW_AUDIT_ROOT;
  if (legacyRoot !== undefined && legacyRoot.length > 0) {
    const legacy = LocalTelemetryConfigSchema.parse({
      schemaVersion: 1,
      enabled: true,
      auditRoot: legacyRoot,
      host: environment.CONTEXT_OVERFLOW_AUDIT_HOST === "agency-copilot" ? "agency-copilot" : "copilot",
    });
    return { auditRoot: legacy.auditRoot, host: legacy.host };
  }
  const config = await readLocalTelemetryConfig(options);
  return config?.enabled === true ? { auditRoot: config.auditRoot, host: config.host } : null;
}
