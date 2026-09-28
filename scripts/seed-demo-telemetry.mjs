// Seeds a local telemetry audit root by replaying the demo scenarios through the real
// automatic-paste workflow with the real audit recorder attached.
//
// Nothing here manufactures a measurement. Classification, reduction, Evidence Coverage,
// gate decisions and token counts are produced by the shipped engine reading the files in
// `demo/`. Three things are staged, and each is stated in the summary this prints:
//   1. The choices a person would otherwise make by hand: which paste is sent, which
//      evidence is attached, and which button is clicked.
//   2. Model advice, because there is no host model catalog offline. Every proposal says so
//      in its own reasons.
//   3. Recording timestamps, shifted by a constant per session so the recordings land on a
//      date range instead of all landing in the minute the script ran. Durations, ordering,
//      causality and every measured value are untouched.
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const demos = join(root, "demo");
const DEFAULT_FROM = "2026-09-21";
const DEFAULT_TO = "2026-09-28";
const DAY_MS = 86_400_000;

function log(line = "") {
  process.stdout.write(`${line}\n`);
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function fixture(...parts) {
  return readFile(join(demos, ...parts), "utf8");
}

function withTerminal(prompt, content) {
  return `${prompt}\n\n[Terminal output]\n${content}\n`;
}

const CATALOG = [
  { id: "gpt-5.4-mini", name: "GPT-5.4 mini", enabled: true },
  { id: "gpt-5.6-sol", name: "GPT-5.6 Sol", enabled: true },
  { id: "claude-sonnet-5", name: "Claude Sonnet 5", enabled: true },
];
const ELIGIBLE = CATALOG.map(({ id }) => id);

// Scripted stands-in for the host selector. It cannot see a real catalog offline, so every
// proposal says where it came from rather than implying live host metadata.
const ADVICE = {
  keep: {
    action: "keep-current",
    currentModelId: "gpt-5.4-mini",
    recommendedModelId: null,
    eligibleModelIds: ELIGIBLE,
    reasons: ["Scripted demo selector: the supplied evidence is self-contained, so the current model is kept."],
  },
  deeper: {
    action: "recommend-model",
    currentModelId: "gpt-5.4-mini",
    recommendedModelId: "gpt-5.6-sol",
    eligibleModelIds: ELIGIBLE,
    reasons: ["Scripted demo selector: this capture weighs competing causes across services, so a deeper-reasoning model is suggested."],
  },
  alternate: {
    action: "recommend-model",
    currentModelId: "gpt-5.4-mini",
    recommendedModelId: "claude-sonnet-5",
    eligibleModelIds: ELIGIBLE,
    reasons: ["Scripted demo selector: this capture is long and mostly source, so a larger-context model is suggested."],
  },
  gather: {
    action: "gather-evidence",
    currentModelId: "gpt-5.4-mini",
    recommendedModelId: null,
    eligibleModelIds: ELIGIBLE,
    reasons: ["Scripted demo selector: too little of the failure is supplied to judge model fit yet."],
  },
};

function selectorFor(advice) {
  if (advice === "unavailable") {
    return { async select() { throw new Error("The scripted selector reported no host catalog."); } };
  }
  return { async select() { return ADVICE[advice]; } };
}

function dayOf(from, index) {
  return new Date(Date.parse(`${from}T00:00:00.000Z`) + index * DAY_MS).toISOString().slice(0, 10);
}

async function main() {
  const { values, tokens } = parseArgs({
    args: process.argv.slice(2),
    strict: true,
    options: {
      "audit-root": { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      force: { type: "boolean" },
      "keep-config": { type: "boolean" },
      help: { type: "boolean" },
    },
    tokens: true,
  });
  for (const name of ["audit-root", "from", "to", "force", "keep-config", "help"]) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new Error(`Provide --${name} only once.`);
    }
  }
  if (values.help === true) {
    log("Usage: node scripts/seed-demo-telemetry.mjs [options]");
    log();
    log("  --audit-root <absolute path>  Where to write recordings (default: <repo>\\.telemetry-demo).");
    log(`  --from <YYYY-MM-DD>           First recording date (default: ${DEFAULT_FROM}).`);
    log(`  --to <YYYY-MM-DD>             Last recording date (default: ${DEFAULT_TO}).`);
    log("  --force                       Replace an existing seeded audit root.");
    log("  --keep-config                 Do not touch telemetry.json; print the --audit-root command instead.");
    return;
  }

  const from = values.from ?? DEFAULT_FROM;
  const to = values.to ?? DEFAULT_TO;
  for (const [label, value] of [["--from", from], ["--to", to]]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) {
      throw new Error(`${label} must be a real calendar date as YYYY-MM-DD.`);
    }
  }
  const span = Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS) + 1;
  if (span < 1) throw new Error("--from must not be later than --to.");
  if (span > 60) throw new Error("Seed at most 60 days so the trend view stays readable.");

  const built = join(root, "apps", "plugin", "dist", "paste-workflow.js");
  if (!await exists(built)) {
    throw new Error("The plugin is not built. Run npm run build first, then rerun this command.");
  }
  const { createAutomaticPasteWorkflow } = await import(pathToFileURL(built).href);
  const { configureLocalTelemetry, localTelemetryPaths, readLocalTelemetryConfig } =
    await import(pathToFileURL(join(root, "apps", "plugin", "dist", "telemetry-config.js")).href);

  const auditRoot = values["audit-root"] === undefined
    ? join(root, ".telemetry-demo")
    : resolve(values["audit-root"]);
  if (await exists(join(auditRoot, "sessions"))) {
    if (values.force !== true) {
      throw new Error(`${auditRoot} already holds recordings. Rerun with --force to replace them, or pass --audit-root <other path>.`);
    }
    await rm(auditRoot, { recursive: true, force: true });
    log(`Replaced the previous seeded recordings in ${auditRoot}.`);
  }
  await mkdir(auditRoot, { recursive: true, mode: 0o700 });

  if (process.env.CONTEXT_OVERFLOW_AUDIT_ROOT !== undefined) {
    log("WARNING: CONTEXT_OVERFLOW_AUDIT_ROOT is set in this shell and overrides telemetry.json.");
    log(`         Unset it, or the dashboard will read ${process.env.CONTEXT_OVERFLOW_AUDIT_ROOT} instead.`);
    log();
  }

  let backup = null;
  if (values["keep-config"] !== true) {
    const { configPath } = localTelemetryPaths();
    const existing = await readLocalTelemetryConfig().catch(() => null);
    if (existing !== null && await exists(configPath)) {
      backup = `${configPath}.before-demo-seed`;
      await rename(configPath, backup);
    }
    await configureLocalTelemetry({ auditRoot, host: "copilot", enabled: true });
  }

  const workspaces = await mkdtemp(join(tmpdir(), "context-overflow-seed-"));
  const telemetry = { auditRoot, appVersion: "0.3.0", host: "copilot" };
  const started = Date.now();

  /**
   * Moves one finished recording onto its scheduled instant by shifting every timestamp in it
   * by the same amount, so durations, ordering and causality are exactly as recorded.
   */
  async function placeSession(sessionId, at, interrupted) {
    const directory = join(auditRoot, "sessions", `${sessionId}.session`);
    const manifestPath = join(directory, "session.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const offset = Date.parse(at) - Date.parse(manifest.startedAt);
    const shift = (value) => new Date(Date.parse(value) + offset).toISOString();
    manifest.startedAt = shift(manifest.startedAt);
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    const eventsDirectory = join(directory, "events");
    for (const name of await readdir(eventsDirectory)) {
      const path = join(eventsDirectory, name);
      const events = (await readFile(path, "utf8")).split("\n").filter((entry) => entry.length > 0)
        .map((entry) => JSON.parse(entry));
      // An interrupted producer leaves its stream without a stop; every remaining record is
      // exactly what the engine wrote.
      const kept = interrupted
        ? events.filter((event) => event.eventType !== "session.ended" && event.eventType !== "producer.stopped")
        : events;
      const lines = kept.map((event) =>
        JSON.stringify({ ...event, occurredAt: shift(event.occurredAt), recordedAt: shift(event.recordedAt) }));
      await writeFile(path, `${lines.join("\n")}\n`, { mode: 0o600 });
    }
  }

  async function present(workflow) {
    const state = await workflow.current();
    if (state === null || state.schemaVersion !== 2 || state.pipeline === null) {
      throw new Error("The review did not reach a bound pipeline state.");
    }
    const request = { binding: state.binding, projectionDigest: state.pipeline.projectionDigest };
    await workflow.recordPresented(request);
    return { state, request };
  }

  // The panel seeds its attachment chips from the state, and a send must replay exactly those.
  async function send(workflow, onContinue = async () => undefined) {
    const { state, request } = await present(workflow);
    const attachments = (state.canvasAttachments ?? []).map((entry) => entry.locator ?? entry.path);
    await workflow.continueWithPreparedContext(
      { ...request, ...(attachments.length === 0 ? {} : { attachments }) },
      onContinue,
    );
    await workflow.writeGate();
    await workflow.completeActiveTurn();
    return state;
  }

  async function advise(workflow, state, decision) {
    const result = state.summary.modelSelection;
    if (result === undefined) return;
    const recommends = result.action === "recommend-model";
    const view = {
      schemaVersion: 1,
      adviceId: randomUUID(),
      result,
      availableModels: CATALOG,
      catalogStatus: result.status === "unavailable" ? "unavailable" : "available",
      observedCurrentModelId: result.currentModelId,
      policyVersion: "demo-seed-1",
      currentContextWindowTokens: 128_000,
      currentModelCostPerMillionTokens: 0.5,
      recommendedModelCostPerMillionTokens: recommends ? 2 : null,
      facts: [],
      decision: "pending",
      canAccept: recommends,
      message: "Selecting a model is separate from approving or sending the prompt.",
    };
    await workflow.recordModelSelectionAssessment(view);
    if (!recommends || decision === undefined) return;
    await workflow.recordModelSelectionDecision(
      { ...view, decision: decision === "accept" ? "accepted" : "rejected", canAccept: false },
      decision,
    );
  }

  const react = "1 - react product list";
  const ci = "2 - ci incident";
  const pricing = "3 - pricing bug fix";
  const ciLog = "logs/ci-run-4812-full.log";
  const ciSources = [
    "services/worker/src/queue/lease.ts",
    "services/worker/src/queue/scheduler.ts",
    "services/worker/src/store/lease-store.ts",
    "services/worker/integration/lease-renewal.test.ts",
  ];
  const pricingTest = "tests/pricing/discount.test.ts";
  const pricingRef = '<copilot-ref kind="file" target-id="src/pricing/discount.ts" label="src/pricing/discount.ts" />';

  // A plain Copilot chat has a working folder with no project files in it.
  const chat = join(workspaces, "plain-chat");
  await mkdir(chat, { recursive: true });

  const scope = {
    react: chat,
    ci: join(demos, ci, "workspace"),
    pricing: join(demos, pricing, "workspace"),
  };

  async function reactPaste(workflow) {
    const first = await workflow.handlePrompt(await fixture(react, "prompt.txt"));
    if (first.kind !== "review") throw new Error("The React paste must open a review.");
    return first;
  }

  async function reactWithTrace(workflow, first) {
    await workflow.rescoreEditedPrompt(withTerminal(
      first.summary.suggestedPrompt,
      await fixture(react, "evidence", "console-stack.txt"),
    ));
    return present(workflow);
  }

  async function reactWithSources(workflow, traced) {
    const uploads = [];
    for (const path of ["src/components/ProductList.jsx", "src/App.jsx"]) {
      uploads.push(await workflow.storeUpload(path, await fixture(react, "evidence", ...path.split("/"))));
    }
    await workflow.rescoreEditedPrompt(traced.summary.suggestedPrompt, uploads.map(({ locator }) => locator));
  }

  async function ciPaste(workflow) {
    const first = await workflow.handlePrompt(await fixture(ci, "prompt.txt"));
    if (first.kind !== "review") throw new Error("The CI paste must open a review.");
    return first;
  }

  async function ciWithLog(workflow, first) {
    return workflow.rescoreEditedPrompt(
      withTerminal(first.summary.suggestedPrompt, await fixture(ci, "captures", "redis-slowlog.txt")),
      [ciLog],
    );
  }

  async function pricingPaste(workflow) {
    const prompt = await fixture(pricing, "prompt.txt");
    const first = await workflow.handlePrompt(prompt, undefined, { rawPrompt: `${prompt}\n${pricingRef}` });
    if (first.kind !== "review") throw new Error("The pricing paste must open a review.");
    return first;
  }

  // Each recipe is one paste and everything the user then did with it.
  const RECIPES = {
    "react-sufficient": { scope: "react", async run(workflow) {
      const first = await reactPaste(workflow);
      await present(workflow);
      await workflow.writeGate();
      const traced = await reactWithTrace(workflow, first);
      await reactWithSources(workflow, traced.state);
      const { state } = await present(workflow);
      await advise(workflow, state, "reject");
      await send(workflow);
    } },
    "react-traced-then-cancelled": { scope: "react", async run(workflow) {
      const first = await reactPaste(workflow);
      await present(workflow);
      await workflow.writeGate();
      const traced = await reactWithTrace(workflow, first);
      await advise(workflow, traced.state, undefined);
      await workflow.cancel();
    } },
    "react-kept-original": { scope: "react", async run(workflow) {
      await reactPaste(workflow);
      const { request } = await present(workflow);
      await workflow.writeGate();
      await workflow.continueWithOriginalPrompt(request, async () => undefined);
      await workflow.completeActiveTurn();
    } },
    "react-send-failed": { scope: "react", async run(workflow) {
      await reactPaste(workflow);
      const offered = await present(workflow);
      await workflow.continueWithPreparedContext(offered.request, async () => {
        throw new Error("The host send interface rejected this turn.");
      }).catch(() => undefined);
      await workflow.retryAfterSendFailure({ outcome: "not-sent" });
      await send(workflow);
    } },
    "react-abandoned": { scope: "react", async run(workflow) {
      await reactPaste(workflow);
      await present(workflow);
      await workflow.writeGate();
    } },
    "ci-log-attached": { scope: "ci", async run(workflow) {
      const first = await ciPaste(workflow);
      await present(workflow);
      await workflow.writeGate();
      const full = await ciWithLog(workflow, first);
      await present(workflow);
      await workflow.rescoreEditedPrompt(full.summary.suggestedPrompt, [ciLog, ...ciSources]);
      const { state } = await present(workflow);
      await advise(workflow, state, "accept");
      await send(workflow);
    } },
    "ci-log-only": { scope: "ci", async run(workflow) {
      const first = await ciPaste(workflow);
      await present(workflow);
      await workflow.writeGate();
      await ciWithLog(workflow, first);
      const { state } = await present(workflow);
      await advise(workflow, state, "reject");
      await send(workflow);
    } },
    "ci-initial-cancelled": { scope: "ci", async run(workflow) {
      await ciPaste(workflow);
      const { state } = await present(workflow);
      await workflow.writeGate();
      await advise(workflow, state, undefined);
      await workflow.cancel();
    } },
    "ci-send-failed": { scope: "ci", async run(workflow) {
      const first = await ciPaste(workflow);
      await present(workflow);
      await ciWithLog(workflow, first);
      const offered = await present(workflow);
      await workflow.continueWithPreparedContext(offered.request, async () => {
        throw new Error("The host send interface rejected this turn.");
      }).catch(() => undefined);
      await workflow.retryAfterSendFailure({ outcome: "not-sent" });
      await send(workflow);
    } },
    "ci-kept-original": { scope: "ci", async run(workflow) {
      await ciPaste(workflow);
      const { request } = await present(workflow);
      await workflow.writeGate();
      await workflow.continueWithOriginalPrompt(request, async () => undefined);
      await workflow.completeActiveTurn();
    } },
    "pricing-test-attached": { scope: "pricing", async run(workflow) {
      const first = await pricingPaste(workflow);
      await present(workflow);
      await workflow.writeGate();
      await workflow.rescoreEditedPrompt(first.summary.suggestedPrompt, [pricingTest]);
      const { state } = await present(workflow);
      await advise(workflow, state, undefined);
      await send(workflow);
    } },
    "pricing-sent-partial": { scope: "pricing", async run(workflow) {
      await pricingPaste(workflow);
      const { state } = await present(workflow);
      await advise(workflow, state, "accept");
      await send(workflow);
    } },
    "pricing-cancelled": { scope: "pricing", async run(workflow) {
      await pricingPaste(workflow);
      await present(workflow);
      await workflow.writeGate();
      await workflow.cancel();
    } },
    "pricing-kept-original": { scope: "pricing", async run(workflow) {
      await pricingPaste(workflow);
      const { request } = await present(workflow);
      await workflow.writeGate();
      await workflow.continueWithOriginalPrompt(request, async () => undefined);
      await workflow.completeActiveTurn();
    } },
  };

  // Day index from --from, UTC time, model advice, and the pastes reviewed in that session.
  const SCHEDULE = [
    [0, "09:14", "keep", ["react-sufficient"]],
    [0, "11:02", "deeper", ["ci-initial-cancelled"]],
    [0, "15:41", "keep", ["pricing-test-attached"]],
    [1, "08:52", "gather", ["react-traced-then-cancelled", "react-sufficient"]],
    [1, "10:26", "deeper", ["ci-log-attached"]],
    [1, "13:37", "keep", ["pricing-sent-partial"]],
    [1, "16:08", "unavailable", ["react-kept-original"]],
    [2, "09:33", "deeper", ["ci-log-only"]],
    [2, "12:19", "keep", ["pricing-test-attached", "pricing-cancelled"]],
    [2, "14:55", "alternate", ["react-send-failed"]],
    [3, "08:41", "keep", ["react-sufficient"]],
    [3, "10:12", "deeper", ["ci-log-attached"]],
    [3, "11:48", "gather", ["ci-send-failed"]],
    [3, "14:23", "keep", ["pricing-test-attached"]],
    [3, "17:05", "unavailable", ["pricing-kept-original"]],
    [4, "09:07", "alternate", ["react-traced-then-cancelled"]],
    [4, "11:31", "deeper", ["ci-log-attached", "ci-kept-original"]],
    [4, "13:58", "keep", ["pricing-test-attached"]],
    [4, "16:44", "keep", ["react-sufficient"]],
    [5, "10:39", "gather", ["react-abandoned"]],
    [5, "13:16", "deeper", ["ci-log-only"]],
    [6, "09:58", "keep", ["pricing-sent-partial", "pricing-test-attached"]],
    [6, "12:27", "alternate", ["react-send-failed"]],
    [7, "08:36", "deeper", ["ci-log-attached"]],
    [7, "10:44", "keep", ["react-sufficient"]],
    [7, "12:09", "keep", ["pricing-test-attached"]],
    [7, "14:02", "unavailable", ["ci-initial-cancelled"]],
  ];

  const now = Date.now();
  const planned = SCHEDULE
    .map(([offset, time, advice, recipes]) => ({
      at: `${dayOf(from, offset % span)}T${time}:00.000Z`,
      advice,
      recipes,
    }))
    .filter((entry) => {
      if (Date.parse(entry.at) <= now) return true;
      log(`Skipping the recording scheduled at ${entry.at}: that instant has not happened yet.`);
      return false;
    })
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at));

  log(`Recording ${planned.length} sessions through the real plugin:`);
  const days = new Set();
  let pastes = 0;
  for (const [position, entry] of planned.entries()) {
    const label = `${String(position + 1).padStart(2, "0")}-${entry.recipes[0]}`;
    const workflowRoot = join(workspaces, label);
    const first = RECIPES[entry.recipes[0]];
    if (first === undefined) throw new Error(`Unknown recipe "${entry.recipes[0]}".`);
    const workflow = createAutomaticPasteWorkflow(workflowRoot, {
      sourceRoot: scope[first.scope],
      modelSelection: { selector: selectorFor(entry.advice) },
      telemetry,
    });
    for (const name of entry.recipes) {
      const recipe = RECIPES[name];
      if (recipe === undefined) throw new Error(`Unknown recipe "${name}".`);
      if (recipe.scope !== first.scope) {
        throw new Error(`Recipes in one session must share a workspace: ${entry.recipes.join(", ")}.`);
      }
      await recipe.run(workflow);
      pastes += 1;
    }
    await workflow.closeTelemetry(true);
    const sidecar = JSON.parse(await readFile(join(workflowRoot, "audit-state.json"), "utf8"));
    await placeSession(sidecar.auditSessionId, entry.at, entry.recipes.includes("react-abandoned"));
    days.add(entry.at.slice(0, 10));
    log(`  ${entry.at.slice(0, 16).replace("T", " ")}Z  ${entry.recipes.join(" + ")}`);
  }
  await rm(workspaces, { recursive: true, force: true });

  const { aggregateAudit, readAuditDirectory } =
    await import(pathToFileURL(join(root, "packages", "observability", "dist", "index.js")).href);
  const report = aggregateAudit(await readAuditDirectory(auditRoot), { mode: "interactive" });
  const coverage = report.evidenceCoverage;
  const average = coverage.averageCoverage === null ? "n/a" : `${coverage.averageCoverage.toFixed(1)}%`;
  const reduction = report.metrics.reductionPercent === null ? "n/a" : `${report.metrics.reductionPercent.toFixed(1)}%`;

  log();
  log(`Recorded ${report.metrics.sessions} sessions and ${pastes} reviewed pastes in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
  log(`  Dates               ${from} to ${to}, ${days.size} day(s) with activity`);
  log(`  Preparations        ${report.metrics.assessments} (${coverage.assessments} with an Evidence Coverage report)`);
  log(`  Average coverage    ${average}, ${coverage.improvedWorkflows} workflow(s) improved as evidence arrived`);
  log(`  Verdicts            ${coverage.verdicts.sufficient} sufficient / ${coverage.verdicts.partial} partial / ${coverage.verdicts.insufficient} insufficient`);
  log(`  Write gates         ${coverage.gates.explained}/${coverage.gates.evaluated} carry the report they enforced`);
  log(`  Offers              ${report.metrics.acceptances} accepted / ${report.metrics.suggestions} shown`);
  log(`  Submissions         ${report.metrics.submitted} submitted / ${report.metrics.submissions} attempted`);
  log(`  Model advice        ${report.modelSelection.assessments} assessed / ${report.modelSelection.recommendations} recommended / ${report.modelSelection.unavailable} unavailable`);
  log(`  Estimated reduction ${reduction} across accepted contexts`);
  log(`  Data quality        ${report.quality.status}, ${report.quality.issues.length} recording notice(s)`);
  log(`  Audit root          ${auditRoot}`);
  log();
  log("These are real recordings: the engine measured the pastes in demo\\. Three things are");
  log("staged and nothing else: which paste was sent and which button was clicked; model advice,");
  log("which is a scripted selector and says so in its own reasons; and the recording timestamps,");
  log("shifted by a constant per session onto the dates above. Durations, ordering, causality and");
  log("every measured value are exactly as the engine produced them.");
  log();
  if (values["keep-config"] === true) {
    log("Record the video with:");
    log(`  npm run --silent cli -- dashboard --audit-root "${auditRoot}"`);
  } else {
    log("Record the video with:");
    log("  npm run dashboard");
    log();
    log("To undo:");
    log("  npm run --silent cli -- telemetry disable");
    if (backup !== null) log(`  Restore your previous configuration from ${backup}`);
    log(`  Remove ${auditRoot}`);
  }
}

main().catch((error) => {
  process.stderr.write(`\nseed-demo-telemetry: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
