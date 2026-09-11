import { join } from "node:path";
import { hashText } from "@context-overflow/core";
import { LocalFileScope } from "@context-overflow/intake";
import { FileSystemStore } from "@context-overflow/retrieval";
import { AttemptSchema, EvaluationError, LiveScopeSchema } from "./contracts.js";
import type { Attempt, LiveScope } from "./contracts.js";
import { parseLocal, readLocal, writeExclusive } from "./local.js";

export function consentFingerprint(scope: LiveScope): string {
  return hashText(JSON.stringify(LiveScopeSchema.parse(scope)));
}

export function checkConsent(scope: LiveScope, consent: string | undefined): void {
  if (scope.model === null || scope.maxCalls === null || consent !== consentFingerprint(scope)) {
    throw new EvaluationError("explicit-consent-required", "Live evaluation requires an explicit concrete model, total max-calls and the exact consent fingerprint from an offline plan for this output directory. No live call was authorized.");
  }
  if (scope.eligibleRequestCount > scope.maxCalls) {
    throw new EvaluationError("insufficient-call-cap", "The eligible original/prepared schedule exceeds the explicit total call cap. Select fewer bundled fixtures/repeats and approve that new plan.");
  }
  if (scope.eligibleRequestCount !== scope.payloads.filter((payload) => payload.liveEligible).length * scope.repeatCount * 2
    || scope.payloads.length !== scope.selectedFixtures.length
    || scope.payloads.some((payload, position) => payload.fixtureId !== scope.selectedFixtures[position])) {
    throw new EvaluationError("invalid-evaluation-schedule", "The bound synthetic schedule does not match its payloads and eligible call count.");
  }
}

export class EvaluationBudget {
  readonly #directory: LocalFileScope;
  readonly #authorization: string;
  readonly #fingerprint: string;
  readonly #scope: LiveScope;

  private constructor(directory: LocalFileScope, authorization: string, fingerprint: string, scope: LiveScope) {
    this.#directory = directory;
    this.#authorization = authorization;
    this.#fingerprint = fingerprint;
    this.#scope = LiveScopeSchema.parse(scope);
  }

  static async open(output: FileSystemStore, scope: LiveScope, consent: string | undefined): Promise<EvaluationBudget> {
    checkConsent(scope, consent);
    const fingerprint = consentFingerprint(scope);
    const store = await FileSystemStore.open(join(output.directory, `allowance-${fingerprint.slice(7)}`));
    const directory = await LocalFileScope.open(store.directory);
    const authorization = JSON.stringify({
      kind: "explicit-bundled-synthetic-consent", schemaVersion: 1, fingerprint, scope,
      boundary: "Not a review approval. No arbitrary inputs, tools, model changes, judges or allowance resets.",
    });
    await writeExclusive(directory, "consent.json", authorization);
    const budget = new EvaluationBudget(directory, authorization, fingerprint, scope);
    await budget.verify();
    return budget;
  }

  async verify(): Promise<void> {
    if (await readLocal(this.#directory, "consent.json") !== this.#authorization) {
      throw new EvaluationError("consent-changed", "The independently bound evaluation consent record is missing or changed. Nothing further may be sent.");
    }
  }

  #reservation(attempt: Attempt): string {
    return JSON.stringify({
      kind: "conservative-attempt-reservation", fingerprint: this.#fingerprint,
      order: attempt.order, pair: attempt.pair, repetition: attempt.repetition, fixtureId: attempt.fixtureId,
      side: attempt.side, payloadHash: attempt.payloadHash, model: attempt.configuredModel,
    });
  }

  async reserve(attempt: Attempt): Promise<boolean> {
    await this.verify();
    const index = this.#scope.selectedFixtures.indexOf(attempt.fixtureId);
    const payload = this.#scope.payloads[index];
    const pair = index * this.#scope.repeatCount + attempt.repetition;
    const firstSide = pair % 2 === 1 ? "original" : "prepared";
    const order = (pair - 1) * 2 + (attempt.side === firstSide ? 1 : 2);
    if (index === -1 || payload === undefined || !payload.liveEligible
      || attempt.repetition < 1 || attempt.repetition > this.#scope.repeatCount
      || attempt.pair !== pair || attempt.order !== order
      || attempt.configuredModel !== this.#scope.model || attempt.payloadHash !== payload[attempt.side]) {
      throw new EvaluationError("outside-authorized-schedule", "The attempted call is not one of the exact capped synthetic pair slots.");
    }
    const record = this.#reservation(attempt);
    const created = await writeExclusive(this.#directory, `attempt-${attempt.order}.json`, record);
    if (await readLocal(this.#directory, `attempt-${attempt.order}.json`) !== record) {
      throw new EvaluationError("attempt-record-changed", "An existing attempt reservation is incomplete or belongs to another schedule. It is not retried.");
    }
    return created;
  }

  async hasReservation(attempt: Attempt): Promise<boolean> {
    await this.verify();
    const record = await readLocal(this.#directory, `attempt-${attempt.order}.json`);
    if (record === null) return false;
    if (record !== this.#reservation(attempt)) {
      throw new EvaluationError("attempt-record-changed", "An existing attempt reservation is incomplete or belongs to another schedule. It is not retried.");
    }
    return true;
  }

  async markPrompt(attempt: Attempt): Promise<void> {
    await this.verify();
    if (await readLocal(this.#directory, `attempt-${attempt.order}.json`) !== this.#reservation(attempt)) {
      throw new EvaluationError("unreserved-attempt", "A prompt requires its exact durable reservation immediately before send.");
    }
    if (!await writeExclusive(this.#directory, `prompt-${attempt.order}.json`, JSON.stringify({ payloadHash: attempt.payloadHash }))) {
      throw new EvaluationError("repeated-evaluation-send", "This attempt already requested its prompt. A second send is forbidden.");
    }
  }

  async prior(attempt: Attempt): Promise<Attempt> {
    const result = await readLocal(this.#directory, `result-${attempt.order}.json`);
    if (result !== null) {
      const parsed = AttemptSchema.safeParse(parseLocal(result));
      if (!parsed.success || this.#reservation(parsed.data) !== this.#reservation(attempt) || !parsed.data.countedAgainstCap) {
        throw new EvaluationError("invalid-attempt-result", "A saved attempt result is invalid or no longer matches the authorized schedule.");
      }
      return { ...parsed.data, origin: "prior-local-attempt" };
    }
    return this.interrupted(attempt, await readLocal(this.#directory, `prompt-${attempt.order}.json`) !== null,
      "A durable reservation exists without a terminal result. It may have been sent and will never be retried automatically.");
  }

  interrupted(attempt: Attempt, promptRequested: boolean, reason: string): Attempt {
    return {
      ...attempt, outcome: "interrupted", countedAgainstCap: true,
      origin: "prior-local-attempt",
      promptRequested, reason, response: null, score: null, effectiveModel: null,
      endToEndMs: null, providerInferenceMs: null,
      usage: { status: "unavailable", inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reason: "No verified complete prior response remains." },
      scoreUnavailableReason: "No durable complete response; quality and usage are unavailable.",
    };
  }

  async finish(attempt: Attempt): Promise<void> {
    await this.verify();
    if (!attempt.countedAgainstCap
      || await readLocal(this.#directory, `attempt-${attempt.order}.json`) !== this.#reservation(attempt)) {
      throw new EvaluationError("unreserved-attempt-result", "Only an exact counted reservation can receive a durable terminal result.");
    }
    if (!await writeExclusive(this.#directory, `result-${attempt.order}.json`, JSON.stringify(AttemptSchema.parse(attempt)))) {
      throw new EvaluationError("duplicate-terminal-result", "An attempt already has a terminal result. Results are never replaced to improve a score.");
    }
  }
}
