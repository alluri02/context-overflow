import { basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AuditError, AuditModeSchema, aggregateAudit, readAuditDirectory } from "@context-overflow/observability";
import { startAuditDashboard } from "@context-overflow/dashboard";
import { resolveAutomaticPasteTelemetryConfig } from "@context-overflow/plugin";

export function bundledAuditDirectory(): string {
  const directory = dirname(fileURLToPath(import.meta.url));
  return basename(directory) === "runtime" ? resolve(directory, "..", "demo-audit")
    : resolve(directory, "..", "..", "..", "fixtures", "audit");
}

export async function dashboardCommand(args: string[]): Promise<void> {
  const { values, tokens } = parseArgs({
    args, strict: true,
    options: {
      demo: { type: "boolean" }, "audit-root": { type: "string" },
      port: { type: "string" }, mode: { type: "string" }, json: { type: "boolean" },
    },
    tokens: true,
  });
  for (const name of ["demo", "audit-root", "port", "mode", "json"]) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new AuditError("invalid-query", `Provide --${name} only once.`);
    }
  }
  if (values.demo === true && values["audit-root"] !== undefined) {
    throw new AuditError("invalid-query", "Use either --demo or --audit-root, not both.");
  }
  const configured = values.demo === true || values["audit-root"] !== undefined
    ? null
    : await resolveAutomaticPasteTelemetryConfig();
  if (values.demo !== true && values["audit-root"] === undefined && configured === null) {
    throw new AuditError(
      "invalid-query",
      "Local telemetry is not enabled. Run context-overflow telemetry setup, use --demo, or provide --audit-root.",
    );
  }
  const source = values.demo === true ? "demo" : values["audit-root"] === undefined ? "configured" : "explicit";
  const root = values.demo === true ? bundledAuditDirectory() : values["audit-root"] ?? configured?.auditRoot;
  if (root === undefined || !isAbsolute(root)) throw new AuditError("unsafe-audit-path", "--audit-root must be an absolute local path.");
  const selected = AuditModeSchema.safeParse(values.mode ?? (source === "demo" ? "simulated-test" : "interactive"));
  if (!selected.success) throw new AuditError("invalid-query", "Select interactive, simulated-test, offline-eval, or live-eval mode.");
  if (values.json === true) {
    if (values.port !== undefined) throw new AuditError("invalid-query", "--json produces a report, not a listening server; omit --port.");
    process.stdout.write(`${JSON.stringify(aggregateAudit(await readAuditDirectory(root), { mode: selected.data }), null, 2)}\n`);
    return;
  }
  const port = values.port === undefined ? 0 : /^\d+$/.test(values.port) ? Number(values.port) : -1;
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) throw new AuditError("invalid-query", "--port must be an integer from 0 to 65535.");
  const dashboard = await startAuditDashboard({ auditRoot: root, port, defaultMode: selected.data });
  process.stdout.write([
    `Local dashboard: ${dashboard.url}`,
    source === "demo" ? "SIMULATED DATA: manufactured session files, not live plugin measurements."
      : source === "configured" ? "Reading the configured local telemetry root; no demo fallback."
        : "Reading the explicitly selected audit root; no demo fallback.",
    "Read-only, loopback-only, no models or uploads. The capability URL grants access to private metadata.",
    "Press Ctrl+C to stop.",
    "",
  ].join("\n"));
  let closing = false;
  const stop = () => {
    if (closing) return;
    closing = true;
    void dashboard.close().catch(() => {
      process.stderr.write("Context Overflow dashboard: [shutdown-failed]\n");
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
