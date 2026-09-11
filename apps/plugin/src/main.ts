import { parseArgs } from "node:util";
import { publicError } from "./errors.js";
import { configuredRuntime } from "./runtime.js";
import { serveStdio } from "./server.js";

try {
  const { values } = parseArgs({ options: { config: { type: "string" }, help: { type: "boolean" } }, strict: true });
  if (values.help) {
    process.stdout.write("Context Overflow stdio MCP server\nUse --config <absolute JSON path> or inherited CONTEXT_OVERFLOW_CONFIG.\nNode 24 is required. No source/store/model defaults, hosted service or machine approval.\nSee PLUGIN.md for selected-file configuration and user review.\n");
  } else {
    const onError = (code: string) => {
      process.stderr.write(`Context Overflow: [${code}]\n`);
      if (code === "mcp-protocol" || code === "shutdown-failed") {
        process.exitCode = 1;
      }
    };
    const runtime = await configuredRuntime(values.config ?? process.env.CONTEXT_OVERFLOW_CONFIG, onError);
    const server = await serveStdio(runtime, process.stdin, process.stdout, onError);
    const stop = () => {
      void server.close().catch(() => onError("shutdown-failed"));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }
} catch (error) {
  const details = publicError(error);
  process.stderr.write(`Context Overflow: [${details.code}] ${details.message}\n`);
  process.exitCode = 1;
}
