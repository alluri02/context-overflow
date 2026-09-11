import { isDeepStrictEqual } from "node:util";
import { decodeUtf8, hashBytes, hashText, TextSchema } from "@context-overflow/core";
import { IntegrityError, loadPreparedContext } from "@context-overflow/reducer";
import { FileSystemStore, StoreError } from "@context-overflow/retrieval";
import { safeDisplay } from "@context-overflow/review";
import {
  AttemptSchema, EVAL_LIMITS, EvaluationError, EvaluationOptionsSchema, LiveScopeSchema,
  PairedEvaluationReportSchema, UsageSchema, evaluationSettings, unavailableUsage,
} from "./contracts.js";
import type { Attempt, EvaluationOptions, LiveScope, PairedEvaluationReport, Usage } from "./contracts.js";
import { EvaluationBudget, checkConsent, consentFingerprint } from "./budget.js";
import { bundledFixtures, FIXTURE_VERSION } from "./fixtures.js";
import { prepareFixture } from "./gates.js";
import type { PreparedFixture } from "./gates.js";
import { RESPONSE_INSTRUCTIONS, RUBRIC_VERSION } from "./protocol.js";
import { aggregateAttempts, RUBRIC_LIMITATIONS, writeReports } from "./report.js";
import { scoreAnswer } from "./scoring.js";

export interface EvaluationMeasurement {
  readonly text: string;
  readonly effectiveModel: string;
  readonly usage: Usage;
  readonly providerInferenceMs: number | null;
}

export interface EvaluationTransport {
  readonly kind: "copilot-live" | "simulated-test";
  readonly model: string;
  run(prompt: () => Promise<string>, signal: AbortSignal): Promise<EvaluationMeasurement>;
}

export class EvaluationTransportError extends EvaluationError {
  override readonly name = "EvaluationTransportError";
}

interface EvaluationPlan {
  readonly fixtures: readonly PreparedFixture[];
  readonly selected: readonly PreparedFixture[];
  readonly scope: LiveScope;
  readonly fingerprint: string;
}

async function createPlan(options: EvaluationOptions, store: FileSystemStore): Promise<EvaluationPlan> {
  const fixtures: PreparedFixture[] = [];
  for (const fixture of bundledFixtures()) fixtures.push(await prepareFixture(fixture, store));
  const selectedIds = options.fixtureIds ?? fixtures.map((fixture) => fixture.fixture.id);
  const selected = selectedIds.map((id) => {
    const fixture = fixtures.find((item) => item.fixture.id === id);
    if (fixture === undefined) throw new EvaluationError("unknown-synthetic-fixture", "Select a bundled fixture ID shown by offline evaluation; paths and custom cases are forbidden.");
    return fixture;
  });
  const protocolHash = hashText(RESPONSE_INSTRUCTIONS);
  const fingerprint = hashText(JSON.stringify({
    version: FIXTURE_VERSION, rubric: RUBRIC_VERSION, protocolHash,
    fixtures: fixtures.map(({ report }) => ({
      id: report.id, fixtureHash: report.fixtureHash, oracleHash: report.oracleHash,
      caseHandle: report.caseHandle, original: report.original.hash, prepared: report.prepared.hash,
    })),
  }));
  const directory = process.platform === "win32" ? store.directory.toLowerCase() : store.directory;
  const scope = LiveScopeSchema.parse({
    kind: "bundled-synthetic-evaluation-only",
    executionKind: options.mode === "simulated-test" ? "simulated-test" : "copilot-live",
    fixtureSetFingerprint: fingerprint, outputBinding: hashText(directory), protocolHash,
    selectedFixtures: selectedIds, model: options.model,
    settings: evaluationSettings(options.timeoutMs), repeatCount: options.repeatCount, maxCalls: options.maxCalls,
    eligibleRequestCount: selected.filter((fixture) => fixture.report.liveEligible).length * options.repeatCount * 2,
    payloads: selected.map(({ report }) => ({
      fixtureId: report.id, original: report.original.hash, prepared: report.prepared.hash, liveEligible: report.liveEligible,
    })),
  });
  return { fixtures, selected, scope, fingerprint };
}

function plannedAttempt(fixture: PreparedFixture, options: EvaluationOptions, pair: number, repetition: number, order: number, side: Attempt["side"]): Attempt {
  return {
    order, pair, repetition, fixtureId: fixture.fixture.id, side,
    payloadHash: fixture.report[side].hash, configuredModel: options.model, effectiveModel: null,
    outcome: "skipped", origin: "this-invocation", reason: null,
    countedAgainstCap: false, promptRequested: false, endToEndMs: null, providerInferenceMs: null,
    usage: unavailableUsage("No successful real provider usage was reported."),
    response: null, score: null, scoreUnavailableReason: "No successful response; quality is unavailable.",
  };
}

async function priorAttempt(attempt: Attempt, fixture: PreparedFixture, store: FileSystemStore, budget: EvaluationBudget): Promise<Attempt> {
  const prior = await budget.prior(attempt);
  if (prior.response === null) return prior;
  let bytes: Uint8Array;
  try {
    bytes = await store.getBlob(prior.response.handle);
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    return budget.interrupted(prior, prior.promptRequested,
      "The prior exact answer blob is missing, corrupt or inaccessible. Its slot remains counted; no score is reused and no request is resent.");
  }
  const raw = decodeUtf8(bytes);
  const scored = scoreAnswer(raw, fixture, prior.side);
  if (bytes.byteLength !== prior.response.utf8Bytes || hashBytes(bytes) !== prior.response.hash
    || !isDeepStrictEqual(scored.score, prior.score) || scored.reason !== prior.scoreUnavailableReason) {
    return budget.interrupted(prior, prior.promptRequested,
      "The saved raw answer, hash/length or recomputed rubric disagrees with the prior result. It remains counted but is not trusted or resent.");
  }
  return prior;
}

async function executeAttempt(
  attempt: Attempt, fixture: PreparedFixture, store: FileSystemStore, budget: EvaluationBudget,
  transport: EvaluationTransport, signal: AbortSignal,
): Promise<Attempt> {
  if (!await budget.reserve(attempt)) return priorAttempt(attempt, fixture, store, budget);
  attempt.countedAgainstCap = true;
  const started = performance.now();
  try {
    signal.throwIfAborted();
    let requested = false;
    const measured = await transport.run(async () => {
      if (requested) throw new EvaluationError("repeated-evaluation-send", "A pair side may request its prompt only once; retries are forbidden.");
      requested = true;
      signal.throwIfAborted();
      if (!fixture.report.liveEligible) throw new EvaluationError("evidence-not-ready", "The synthetic case is not eligible after validation/readiness gates.");
      const current = await loadPreparedContext(store, fixture.preparation.caseHandle);
      if (current.document.context.preparedText !== fixture.preparedText) {
        throw new EvaluationError("evaluation-payload-changed", "The independently pinned prepared payload changed before send.");
      }
      const text = attempt.side === "original" ? fixture.originalText : fixture.preparedText;
      const bytes = await store.getBlob(fixture.report[attempt.side].handle);
      if (hashBytes(bytes) !== attempt.payloadHash || !Buffer.from(bytes).equals(Buffer.from(text))) {
        throw new EvaluationError("evaluation-payload-changed", "The frozen complete evaluation payload no longer matches its bound hash.");
      }
      await budget.markPrompt(attempt);
      signal.throwIfAborted();
      attempt.promptRequested = true;
      return text;
    }, signal);
    signal.throwIfAborted();
    if (!attempt.promptRequested || measured.effectiveModel !== attempt.configuredModel) {
      throw new EvaluationError("evaluation-provider-protocol", "The provider did not consume the exact prompt with the exact configured model.");
    }
    if (!TextSchema.safeParse(measured.text).success || measured.text.length === 0
      || Buffer.byteLength(measured.text) > EVAL_LIMITS.maxResponseBytes) {
      throw new EvaluationError("evaluation-provider-output", "A complete bounded UTF-8 response is required; partial/oversized output is not a success.");
    }
    const endToEndMs = performance.now() - started;
    const parsedUsage = UsageSchema.safeParse(measured.usage);
    if (!parsedUsage.success) {
      throw new EvaluationError("invalid-provider-usage", "Provider usage did not match a supported measured/unavailable contract; estimates cannot replace it.");
    }
    const usage = parsedUsage.data;
    if (measured.providerInferenceMs !== null
      && (!Number.isFinite(measured.providerInferenceMs) || measured.providerInferenceMs < 0)) {
      throw new EvaluationError("invalid-provider-timing", "Provider inference latency must be an actually reported finite nonnegative value or unavailable.");
    }
    const bytes = Buffer.from(measured.text);
    const answerHandle = await store.putBlob(bytes);
    const scored = scoreAnswer(measured.text, fixture, attempt.side);
    let previewEnd = Math.min(measured.text.length, EVAL_LIMITS.maxPreviewUnits);
    if (/[\uD800-\uDBFF]/.test(measured.text[previewEnd - 1] ?? "")) previewEnd -= 1;
    signal.throwIfAborted();
    attempt = {
      ...attempt, outcome: "succeeded", effectiveModel: measured.effectiveModel, endToEndMs,
      providerInferenceMs: transport.kind === "simulated-test" ? null : measured.providerInferenceMs,
      usage: transport.kind === "simulated-test" ? unavailableUsage("Simulation is not actual provider usage.") : usage,
      response: {
        handle: answerHandle, hash: hashBytes(bytes), utf8Bytes: bytes.byteLength,
        encoding: "display-escaped-preview", preview: safeDisplay(measured.text.slice(0, previewEnd)),
        previewTruncated: previewEnd < measured.text.length,
      },
      score: scored.score, scoreUnavailableReason: scored.reason,
    };
  } catch (error) {
    if (!signal.aborted && !(error instanceof EvaluationError) && !(error instanceof IntegrityError) && !(error instanceof StoreError)) throw error;
    const unavailable = error instanceof EvaluationTransportError
      && ["provider-startup", "provider-auth", "provider-isolation"].includes(error.code);
    attempt = {
      ...attempt, outcome: signal.aborted ? "cancelled" : unavailable ? "unavailable" : "failed",
      endToEndMs: performance.now() - started,
      reason: signal.aborted ? "Evaluation cancelled or timed out. Reserved/potentially sent calls remain counted."
        : error instanceof EvaluationError ? `[${error.code}] ${error.message}`
          : "Independent local integrity/storage validation failed before completion.",
      score: null, scoreUnavailableReason: "There is no accepted complete successful response; no root-cause score was assigned.",
      response: null, usage: unavailableUsage("Actual usage is unavailable for this failed, cancelled or unavailable attempt."),
      providerInferenceMs: null,
    };
  }
  await budget.finish(attempt);
  return AttemptSchema.parse(attempt);
}

export async function runEvaluation(
  input: unknown, outputDirectory: string, transport?: EvaluationTransport, signal: AbortSignal = new AbortController().signal,
): Promise<{ report: PairedEvaluationReport; artifacts: { json: string; markdown: string; telemetry: string } }> {
  const options = EvaluationOptionsSchema.parse(input);
  const store = await FileSystemStore.open(outputDirectory);
  const plan = await createPlan(options, store);
  if (options.mode === "offline" && transport !== undefined) {
    throw new EvaluationError("offline-provider-forbidden", "An offline evaluation cannot receive or start a transport.");
  }
  if (transport !== undefined && (transport.kind !== plan.scope.executionKind || transport.model !== options.model)) {
    throw new EvaluationError("evaluation-transport-mismatch", "The transport kind/model differs from the exact authorized plan. Test simulations cannot become live results.");
  }
  if (options.mode !== "offline") checkConsent(plan.scope, options.consent);
  const budget = options.mode === "offline" ? null : await EvaluationBudget.open(store, plan.scope, options.consent);
  const attempts: Attempt[] = [];
  let pair = 0;
  let stopped: string | null = null;
  for (const fixture of plan.selected) {
    for (let repetition = 1; repetition <= options.repeatCount; repetition += 1) {
      pair += 1;
      const sides: Attempt["side"][] = pair % 2 === 1 ? ["original", "prepared"] : ["prepared", "original"];
      for (const side of sides) {
        let attempt = plannedAttempt(fixture, options, pair, repetition, attempts.length + 1, side);
        if (!fixture.report.liveEligible) {
          attempt.reason = `Skipped by deterministic integrity/evidence/readiness gates: ${fixture.report.readiness.status}.`;
        } else if (options.mode === "offline") {
          attempt.reason = options.model === null
            ? "Offline only; no model selected or inference access verified, and no live budget/consent granted."
            : "Offline only; the selected model is unverified and no provider was started.";
        } else if (budget !== null && await budget.hasReservation(attempt)) {
          attempt = await priorAttempt(attempt, fixture, store, budget);
        } else if (signal.aborted || stopped !== null) {
          attempt.reason = stopped ?? "Cancelled before this attempt was reserved; nothing was sent for this side.";
        } else if (transport === undefined || budget === null) {
          attempt.outcome = "unavailable";
          attempt.reason = "No isolated Copilot executable/transport configured. Credentials and model access are unverified; no request was made.";
        } else {
          const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]);
          attempt = await executeAttempt(attempt, fixture, store, budget, transport, attemptSignal);
        }
        if (attempt.countedAgainstCap && ["failed", "unavailable", "cancelled", "interrupted"].includes(attempt.outcome)) {
          stopped = "A previous attempt failed, was unavailable, cancelled or interrupted. Remaining unreserved sides are skipped rather than automatically retried.";
        }
        attempts.push(AttemptSchema.parse(attempt));
      }
    }
  }
  const report = PairedEvaluationReportSchema.parse({
    kind: "paired-context-evaluation", schemaVersion: 1, mode: options.mode,
    fixtureVersion: FIXTURE_VERSION, fixtureSetFingerprint: plan.fingerprint,
    scope: plan.scope, consentFingerprint: consentFingerprint(plan.scope),
    rubric: { version: RUBRIC_VERSION, limitations: RUBRIC_LIMITATIONS },
    counting: "Context counts use the core utf8-bytes-div-4 v1 ESTIMATE on each exact complete transmitted payload, including the identical task/response format and framing/handles. These are not model usage; hidden provider system/chat framing is excluded and unavailable.",
    latency: "endToEndMs uses a monotonic clock around startup, exact-prompt validation, send, response and isolated transport cleanup. It excludes report/scoring writes. providerInferenceMs is separately unavailable unless actually reported; offline attempts have no latency.",
    fixtures: plan.fixtures.map((fixture) => fixture.report), attempts,
    aggregate: aggregateAttempts(attempts, options.mode, plan.scope.eligibleRequestCount / 2),
  });
  return { report, artifacts: await writeReports(report, store.directory) };
}
