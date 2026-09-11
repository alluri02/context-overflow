import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalFileScope } from "@context-overflow/intake";
import { CopilotConfigSchema } from "./config.js";
import type { CopilotConfig } from "./config.js";
import { PluginError } from "./errors.js";
import type { FreshContextAdapter } from "./handoff.js";
import { WorkerOutputSchema, runtimeEnvironment } from "./worker-contracts.js";
import { PLUGIN_LIMITS } from "./contracts.js";
import { unavailableCopilotUsage } from "./measurement.js";
import type { CopilotMeasuredResult } from "./measurement.js";

export type { CopilotMeasuredResult, CopilotUsage, CopilotUsageUnavailableReason } from "./measurement.js";

const MESSAGES = {
  "provider-startup": "The selected Copilot runtime could not start with SDK protocol 3. Check its installed version and native executable path; it is never auto-updated.",
  "provider-auth": "Strict isolated Copilot authentication is unavailable. Authenticate gh through its supported user-driven flow and confirm Copilot entitlement. Keychain-only/Agency-only credentials are not copied or reused.",
  "provider-isolation": "The runtime could not prove or preserve the configured model, zero plugin hooks and empty tool set. Preflight failures send nothing; an already transmitted prompt cannot be unsent. No successful response is accepted; update/configure the host yourself rather than relaxing isolation.",
  "provider-error": "Copilot reported a provider/auth/model/quota failure. No model switch, application retry or synthetic answer was used.",
  "provider-output-limit": "The provider output exceeded the 64 KiB bound. The request was aborted and no truncated response is accepted.",
  "provider-protocol": "The provider returned an unexpected event or incomplete response. No successful answer is accepted.",
  "provider-cancelled": "The provider operation was cancelled. An already transmitted approved prompt cannot be unsent.",
} as const;

async function waitForExit(exited: Promise<void>, milliseconds: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      exited.then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), milliseconds); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class CopilotAdapter implements FreshContextAdapter {
  readonly model: string;
  readonly #config: CopilotConfig;
  constructor(config: CopilotConfig) {
    this.#config = Object.freeze(CopilotConfigSchema.parse(config));
    this.model = this.#config.model;
  }

  async run(prompt: () => Promise<string>, inputSignal: AbortSignal): Promise<string> {
    return (await this.runMeasured(prompt, inputSignal)).text;
  }

  async runMeasured(prompt: () => Promise<string>, inputSignal: AbortSignal): Promise<CopilotMeasuredResult> {
    const signal = AbortSignal.any([inputSignal, AbortSignal.timeout(this.#config.timeoutMs)]);
    signal.throwIfAborted();
    if (/\.(?:cmd|bat|ps1|sh)$/i.test(this.#config.cliPath)) {
      throw new PluginError("provider-startup", "Select the actual Copilot executable or its Node .js entry, not a shell shim.");
    }
    const executableScope = await LocalFileScope.open(dirname(this.#config.cliPath));
    await executableScope.file(basename(this.#config.cliPath));
    const directory = await mkdtemp(join(tmpdir(), "context-overflow-call-"));
    let response: CopilotMeasuredResult;
    try {
      for (const name of ["home", "cache", "work"]) {
        await mkdir(join(directory, name), { mode: 0o700 });
      }
      signal.throwIfAborted();
      const moduleDirectory = dirname(fileURLToPath(import.meta.url));
      const worker = join(moduleDirectory, basename(moduleDirectory) === "runtime" ? "copilot-worker.mjs" : "copilot-worker.js");
      const child = spawn(process.execPath, ["--max-old-space-size=256", worker], {
        cwd: join(directory, "work"), env: runtimeEnvironment(directory, process.env),
        stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true,
      });
      const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
      let phase: "starting" | "authorizing" | "sent" | "finished" = "starting";
      let stderrBytes = 0;
      let failed = false;
      let callFailure: unknown;
      let rejectCall: (reason: unknown) => void = () => { throw new Error("Provider call has not been initialized."); };
      const cancel = () => rejectCall(signal.reason);
      const result = new Promise<CopilotMeasuredResult>((resolve, reject) => {
        // Keep failures latched through cleanup: resolving a Promise alone would
        // silently accept a second terminal IPC message or late cancellation.
        rejectCall = (reason) => {
          if (!failed) {
            failed = true;
            callFailure = reason;
          }
          reject(reason);
        };
        child.once("error", () => rejectCall(new PluginError("provider-startup", MESSAGES["provider-startup"])));
        child.once("close", (code, exitSignal) => {
          if (phase !== "finished" || code !== 0 || exitSignal !== null) {
            rejectCall(new PluginError("provider-protocol", "The isolated SDK worker exited without a complete response. No fallback is used."));
          }
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          stderrBytes += chunk.byteLength;
          if (stderrBytes > PLUGIN_LIMITS.maxProviderOutputBytes) {
            rejectCall(new PluginError("provider-diagnostic-limit", "The SDK exceeded its bounded diagnostic output limit. Raw subprocess diagnostics are never forwarded."));
          }
        });
        child.on("message", (raw: unknown) => {
          if (failed) return;
          const parsed = WorkerOutputSchema.safeParse(raw);
          if (!parsed.success || phase === "finished") {
            rejectCall(new PluginError("provider-protocol", MESSAGES["provider-protocol"]));
            return;
          }
          const message = parsed.data;
          if (message.kind === "error") {
            phase = "finished";
            rejectCall(new PluginError(message.code, MESSAGES[message.code]));
          } else if (message.kind === "ready" && phase === "starting") {
            phase = "authorizing";
            void (async () => {
              signal.throwIfAborted();
              const text = await prompt();
              signal.throwIfAborted();
              if (failed || phase !== "authorizing") {
                throw new PluginError("provider-protocol", MESSAGES["provider-protocol"]);
              }
              phase = "sent";
              child.send({ kind: "prompt", text }, (error) => {
                if (error !== null) rejectCall(new PluginError("provider-protocol", MESSAGES["provider-protocol"]));
              });
            })().catch(rejectCall);
          } else if (message.kind === "result" && phase === "sent") {
            if (message.effectiveModel !== this.model) {
              rejectCall(new PluginError("provider-isolation", MESSAGES["provider-isolation"]));
              return;
            }
            phase = "finished";
            resolve({
              text: message.text, effectiveModel: message.effectiveModel,
              usage: message.usage ?? unavailableCopilotUsage(), providerInferenceMs: null,
            });
          } else {
            rejectCall(new PluginError("provider-protocol", MESSAGES["provider-protocol"]));
          }
        });
        signal.addEventListener("abort", cancel, { once: true });
        child.send({ kind: "start", config: this.#config, directory }, (error) => {
          if (error !== null) rejectCall(new PluginError("provider-startup", MESSAGES["provider-startup"]));
        });
        if (signal.aborted) cancel();
      });
      let receivedResult = false;
      try {
        response = await result;
        receivedResult = true;
      } finally {
        try {
          // A successful worker already stopped its runtime and is disconnecting.
          // Sending cancel here can race that disconnect and spuriously SIGTERM it.
          if (child.connected && (!receivedResult || failed)) {
            child.send({ kind: "cancel" }, (error) => {
              if (error !== null && child.exitCode === null) {
                child.kill("SIGTERM");
              }
            });
          }
          if (!await waitForExit(exited, 3_000)) {
            child.kill("SIGKILL");
            await waitForExit(exited, 1_000);
            throw new PluginError("provider-cleanup", "The isolated SDK worker did not shut down within its cleanup deadline. Its owned worker was terminated; verify host process cleanup before retrying.");
          }
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      }
      signal.throwIfAborted();
      if (failed) throw callFailure;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    signal.throwIfAborted();
    return response;
  }
}
