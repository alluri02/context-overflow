import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { IdentifierSchema, INTAKE_LIMITS, TextSchema } from "@context-overflow/core";
import { isWithin, LocalFileScope, readSource } from "@context-overflow/intake";
import { PLUGIN_LIMITS } from "./contracts.js";
import { PluginError } from "./errors.js";

const AbsolutePath = TextSchema.min(1).max(4096).refine(
  (path) => isAbsolute(path) && !path.includes("\0") && !path.startsWith("\\\\"),
  "Use an absolute ordinary local path.");
export const CopilotConfigSchema = z.strictObject({
  cliPath: AbsolutePath,
  model: z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/)
    .refine((model) => model.toLowerCase() !== "auto", "Select a concrete model, not auto."),
  timeoutMs: z.number().int().min(1_000).max(300_000).default(120_000),
});
export const PluginConfigSchema = z.strictObject({
  schemaVersion: z.literal(1),
  workspace: AbsolutePath,
  store: AbsolutePath,
  sources: z.array(z.strictObject({
    id: IdentifierSchema,
    path: TextSchema.min(1).max(4096).refine((path) =>
      !isAbsolute(path) && !/[:\0]/.test(path) && !path.split(/[\\/]/).some((part) => part === ".."),
    "Select a relative file within the configured workspace."),
  })).min(1).max(INTAKE_LIMITS.maxSources)
    .refine((sources) => new Set(sources.map((source) => source.id)).size === sources.length, "Source IDs must be unique."),
  allowContentTools: z.boolean().default(false),
  copilot: CopilotConfigSchema.optional(),
});
export type PluginConfig = z.infer<typeof PluginConfigSchema>;
export type CopilotConfig = z.infer<typeof CopilotConfigSchema>;

export interface RuntimeConfig {
  readonly value: PluginConfig;
  readonly sources: LocalFileScope;
  readonly storeParent: LocalFileScope;
  readonly pluginRoot: string;
}

export function installedRoot(): string {
  // Source builds and bundled entry points have deliberately different layouts.
  const directory = dirname(fileURLToPath(import.meta.url));
  return basename(directory) === "runtime" ? dirname(directory) : resolve(directory, "../../..");
}

export async function loadConfig(path: string | undefined): Promise<RuntimeConfig> {
  if (path === undefined) {
    throw new PluginError("configuration-required", "Set CONTEXT_OVERFLOW_CONFIG to an owner-controlled absolute JSON configuration path before starting the host. See PLUGIN.md; no default source or store is selected.");
  }
  AbsolutePath.parse(path);
  const configurationScope = await LocalFileScope.open(dirname(path));
  const input = await readSource({ kind: "file", id: "configuration", path: basename(path) },
    PLUGIN_LIMITS.maxConfigBytes, undefined, { fileScope: configurationScope });
  let data: unknown;
  try {
    data = JSON.parse(input.content);
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
    throw new PluginError("invalid-config", "The configuration must be one complete UTF-8 JSON object, without a BOM.", { cause: error });
  }
  return resolveConfig(PluginConfigSchema.parse(data));
}

export async function resolveConfig(value: PluginConfig): Promise<RuntimeConfig> {
  const parsed = PluginConfigSchema.parse(value);
  const sources = await LocalFileScope.open(parsed.workspace);
  const storeParent = await LocalFileScope.open(dirname(parsed.store));
  const pluginRoot = (await LocalFileScope.open(installedRoot())).directory;
  const store = join(storeParent.directory, basename(parsed.store));
  if (isWithin(pluginRoot, store) || isWithin(store, pluginRoot)) {
    throw new PluginError("unsafe-store-location", "Choose a dedicated writable store outside the installed plugin tree, with an existing ordinary parent directory.");
  }
  return { value: { ...parsed, workspace: sources.directory, store }, sources, storeParent, pluginRoot };
}
