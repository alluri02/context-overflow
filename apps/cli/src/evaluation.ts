import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  EvaluationError, EvaluationOptionsSchema, EvaluationTransportError,
  UsageSchema, formatEvaluationReport, runEvaluation,
} from "@context-overflow/eval";
import type { EvaluationTransport } from "@context-overflow/eval";
import { PluginError } from "@context-overflow/plugin/errors";
import { safeDisplay } from "@context-overflow/review";

export async function evaluationCommand(args: string[]): Promise<void> {
  if (args[0] === "finding") {
    const { readFile } = await import("node:fs/promises");
    const { comparePreparedCase, formatFinding } = await import("@context-overflow/eval");
    const paths = args.slice(1).filter((argument) => argument !== "--json");
    if (paths.length < 2) {
      throw new EvaluationError("invalid-evaluation-report", "eval finding compares at least two saved evaluation report JSON files.");
    }
    const reports = await Promise.all(paths.map(async (path) => JSON.parse(await readFile(path, "utf8"))));
    const finding = comparePreparedCase(reports);
    process.stdout.write(args.includes("--json") ? `${JSON.stringify(finding, null, 2)}\n` : safeDisplay(formatFinding(finding)));
    if (finding.status !== "measured") {
      process.exitCode = 2;
    }
    return;
  }
  const { values, tokens } = parseArgs({
    args, strict: true, allowPositionals: false, tokens: true,
    options: {
      live: { type: "boolean" }, model: { type: "string" }, "cli-path": { type: "string" },
      repeat: { type: "string" }, fixture: { type: "string", multiple: true },
      "max-calls": { type: "string" }, consent: { type: "string" },
      output: { type: "string" }, "timeout-ms": { type: "string" }, json: { type: "boolean" },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || token.name === "fixture") continue;
    if (seen.has(token.name)) throw new EvaluationError("duplicate-evaluation-option", "Each evaluation option except --fixture must occur at most once.");
    seen.add(token.name);
  }
  function integer(value: string | undefined, fallback: number): number {
    if (value === undefined) return fallback;
    if (!/^[1-9]\d*$/.test(value)) throw new EvaluationError("invalid-evaluation-number", "Repeat, timeout and total max-calls must be explicit positive decimal integers.");
    return Number(value);
  }
  const options = EvaluationOptionsSchema.parse({
    mode: values.live ? "live" : "offline",
    model: values.model ?? null, repeatCount: integer(values.repeat, 1),
    ...(values.fixture === undefined ? {} : { fixtureIds: values.fixture }),
    timeoutMs: integer(values["timeout-ms"], 120_000),
    maxCalls: values["max-calls"] === undefined ? null : integer(values["max-calls"], 1),
    ...(values.consent === undefined ? {} : { consent: values.consent }),
  });
  let transport: EvaluationTransport | undefined;
  if (options.mode === "live" && values["cli-path"] !== undefined && options.model !== null) {
    const { CopilotAdapter } = await import("@context-overflow/plugin");
    const adapter = new CopilotAdapter({ cliPath: values["cli-path"], model: options.model, timeoutMs: options.timeoutMs });
    transport = {
      kind: "copilot-live", model: adapter.model,
      async run(prompt, signal) {
        try {
          const result = await adapter.runMeasured(prompt, signal);
          return { ...result, usage: UsageSchema.parse(result.usage) };
        } catch (error) {
          if (!(error instanceof PluginError)) throw error;
          throw new EvaluationTransportError(error.code, error.message, { cause: error });
        }
      },
    };
  }
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error("Explicit evaluation cancellation."));
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const result = await runEvaluation(options, resolve(values.output ?? join(".context-overflow", "eval")), transport, controller.signal);
    process.stdout.write(values.json ? `${JSON.stringify(result.report, null, 2)}\n`
      : safeDisplay(`${formatEvaluationReport(result.report)}\nMachine report: ${result.artifacts.json}\nHuman report: ${result.artifacts.markdown}\nContent-free local telemetry: ${result.artifacts.telemetry}\n`));
    if (result.report.fixtures.some((fixture) => fixture.gate.status === "failed")) process.exitCode = 1;
    else if (options.mode === "live" && result.report.aggregate.noRegression !== "observed") process.exitCode = 2;
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}
