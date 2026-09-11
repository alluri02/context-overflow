import { z } from "zod";
import { join } from "node:path";
import { PREPARATION_LIMITS, TextSchema } from "@context-overflow/core";
import { CopilotConfigSchema } from "./config.js";
import { PLUGIN_LIMITS } from "./contracts.js";
import { CopilotUsageSchema } from "./measurement.js";

export { AssistantUsageMeasurement } from "./measurement.js";

export const WorkerErrorCodeSchema = z.enum([
  "provider-startup", "provider-auth", "provider-isolation", "provider-error",
  "provider-output-limit", "provider-protocol", "provider-cancelled",
]);
export type WorkerErrorCode = z.infer<typeof WorkerErrorCodeSchema>;
export const WorkerInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("start"), config: CopilotConfigSchema, directory: z.string().min(1).max(4096) }),
  z.strictObject({
    kind: z.literal("prompt"),
    text: TextSchema.max(PREPARATION_LIMITS.maxPreparedBytes).refine(
      (text) => Buffer.byteLength(text) <= PREPARATION_LIMITS.maxPreparedBytes, "Approved prompt exceeds 8 MiB."),
  }),
  z.strictObject({ kind: z.literal("cancel") }),
]);
export const WorkerOutputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("ready") }),
  z.strictObject({
    kind: z.literal("result"),
    text: TextSchema.min(1).max(PLUGIN_LIMITS.maxProviderOutputBytes).refine(
      (text) => Buffer.byteLength(text) <= PLUGIN_LIMITS.maxProviderOutputBytes, "Provider response exceeds 64 KiB."),
    effectiveModel: CopilotConfigSchema.shape.model,
    usage: CopilotUsageSchema.optional(),
    providerInferenceMs: z.null().optional(),
  }),
  z.strictObject({ kind: z.literal("error"), code: WorkerErrorCodeSchema }),
]);
export type WorkerOutput = z.infer<typeof WorkerOutputSchema>;

export function runtimeEnvironment(directory: string, inherited: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  // Locations needed by the OS and the CLI's own gh-auth fallback, never tokens,
  // provider overrides, NODE_OPTIONS, instructions or the outer plugin config.
  const allowed = new Set([
    "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "SYSTEMDRIVE",
    "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
    "GH_CONFIG_DIR", "GH_HOST", "XDG_CONFIG_HOME", "LANG", "LC_ALL",
  ]);
  for (const [key, value] of Object.entries(inherited)) {
    if (allowed.has(key.toUpperCase()) && value !== undefined) {
      env[key] = value;
    }
  }
  env.TMP = directory;
  env.TEMP = directory;
  env.TMPDIR = directory;
  env.COPILOT_CACHE_HOME = join(directory, "cache");
  env.COPILOT_HOME = join(directory, "home");
  env.COPILOT_AUTO_UPDATE = "false";
  env.COPILOT_DISABLE_KEYTAR = "1";
  return env;
}
