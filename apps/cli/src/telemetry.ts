import { parseArgs } from "node:util";
import {
  configureLocalTelemetry,
  localTelemetryPaths,
  readLocalTelemetryConfig,
} from "@context-overflow/plugin";
import { PluginError } from "@context-overflow/plugin/errors";

function duplicateOptions(
  tokens: readonly { kind: string; name?: string }[] | undefined,
  names: readonly string[],
): void {
  for (const name of names) {
    if ((tokens ?? []).filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new PluginError("invalid-request", `Provide --${name} only once.`);
    }
  }
}

function print(value: unknown, json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    return;
  }
  const result = value as {
    configured: boolean;
    enabled: boolean;
    configPath: string;
    auditRoot: string;
    host: string;
  };
  process.stdout.write([
    `Local telemetry: ${result.enabled ? "enabled" : "disabled"}`,
    `Configuration: ${result.configPath}`,
    `Audit root: ${result.auditRoot}`,
    `Host label: ${result.host}`,
    result.enabled ? "Restart Copilot or Agency to apply this configuration." : "Restart the host to stop production capture.",
    "",
  ].join("\n"));
}

export async function telemetryCommand(args: string[]): Promise<void> {
  const action = args[0];
  if (action === "setup") {
    const { values, tokens } = parseArgs({
      args: args.slice(1),
      strict: true,
      options: {
        "audit-root": { type: "string" },
        host: { type: "string" },
        json: { type: "boolean" },
      },
      tokens: true,
    });
    duplicateOptions(tokens, ["audit-root", "host", "json"]);
    if (values.host !== undefined && values.host !== "copilot" && values.host !== "agency-copilot") {
      throw new PluginError("invalid-request", "--host must be copilot or agency-copilot.");
    }
    const configured = await configureLocalTelemetry({
      ...(values["audit-root"] === undefined ? {} : { auditRoot: values["audit-root"] }),
      ...(values.host === undefined ? {} : { host: values.host }),
      enabled: true,
    });
    print({
      configured: true,
      enabled: configured.config.enabled,
      configPath: configured.configPath,
      auditRoot: configured.config.auditRoot,
      host: configured.config.host,
    }, values.json === true);
    return;
  }
  if (action === "status") {
    const { values, tokens } = parseArgs({
      args: args.slice(1),
      strict: true,
      options: { json: { type: "boolean" } },
      tokens: true,
    });
    duplicateOptions(tokens, ["json"]);
    const paths = localTelemetryPaths();
    const config = await readLocalTelemetryConfig();
    print({
      configured: config !== null,
      enabled: config?.enabled ?? false,
      configPath: paths.configPath,
      auditRoot: config?.auditRoot ?? paths.defaultAuditRoot,
      host: config?.host ?? "copilot",
    }, values.json === true);
    return;
  }
  if (action === "disable") {
    const { values, tokens } = parseArgs({
      args: args.slice(1),
      strict: true,
      options: { json: { type: "boolean" } },
      tokens: true,
    });
    duplicateOptions(tokens, ["json"]);
    const configured = await configureLocalTelemetry({ enabled: false });
    print({
      configured: true,
      enabled: configured.config.enabled,
      configPath: configured.configPath,
      auditRoot: configured.config.auditRoot,
      host: configured.config.host,
    }, values.json === true);
    return;
  }
  throw new PluginError(
    "invalid-request",
    "Use telemetry setup [--audit-root <absolute directory>] [--host copilot|agency-copilot], telemetry status, or telemetry disable.",
  );
}
