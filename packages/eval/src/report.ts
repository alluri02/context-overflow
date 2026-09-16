import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { LocalFileScope } from "@context-overflow/intake";
import { safeDisplay } from "@context-overflow/review";
import { AggregateSchema, AttemptSchema, EvaluationError, ModelSchema } from "./contracts.js";
import type { Aggregate, Attempt, PairedEvaluationReport } from "./contracts.js";
import { writeExclusive } from "./local.js";

export const RUBRIC_LIMITATIONS = [
  "Automated, finite-taxonomy proximate-cause/citation rubric for curated synthetic cases; not human-certified general debugging accuracy.",
  "A score requires one strict JSON assertion, exact source-occurrence citations and correct missing-evidence handling. Prose, duplicate keys and contradictory guesses are unscored, not substring-matched.",
  "Root cause: 4 points only for correct cause/status with all decisive facts, no unsupported claims and correct gaps; causal citation recall: 2; no hallucinated claims: 1; missing-evidence handling: 1.",
  "Unscored/failed/skipped attempts remain in planned denominators. No-regression is available only when every eligible pair has two successful scored real responses.",
  "No model judge, expected-answer substitution, automatic retries, model fallback or fabricated recording. Simulation is tests only.",
];

export function aggregateAttempts(attempts: readonly Attempt[], mode: PairedEvaluationReport["mode"], eligiblePairs: number): Aggregate {
  const pairs = new Map<number, Attempt[]>();
  for (const attempt of attempts) {
    const pair = pairs.get(attempt.pair) ?? [];
    pair.push(attempt);
    pairs.set(attempt.pair, pair);
  }
  let scoredPairs = 0;
  let regressions = 0;
  let originalCorrect = 0;
  let preparedCorrect = 0;
  for (const pair of pairs.values()) {
    const original = pair.find((attempt) => attempt.side === "original");
    const prepared = pair.find((attempt) => attempt.side === "prepared");
    if (original?.outcome !== "succeeded" || prepared?.outcome !== "succeeded"
      || original.score === null || prepared.score === null) continue;
    scoredPairs += 1;
    originalCorrect += Number(original.score.rootCauseCorrect);
    preparedCorrect += Number(prepared.score.rootCauseCorrect);
    if (Number(prepared.score.rootCauseCorrect) < Number(original.score.rootCauseCorrect)
      || prepared.score.total < original.score.total) regressions += 1;
  }
  const realComplete = mode === "live" && scoredPairs === eligiblePairs && eligiblePairs > 0;
  const noRegression = mode === "simulated-test" ? "simulated-only"
    : mode === "live" && regressions > 0 ? "regression" : realComplete ? "observed" : "unavailable";
  return AggregateSchema.parse({
    plannedAttempts: attempts.length, countedAttempts: attempts.filter((attempt) => attempt.countedAgainstCap).length,
    newlyCountedAttempts: attempts.filter((attempt) => attempt.countedAgainstCap && attempt.origin === "this-invocation").length,
    promptRequests: attempts.filter((attempt) => attempt.promptRequested).length,
    newlyRequestedPrompts: attempts.filter((attempt) => attempt.promptRequested && attempt.origin === "this-invocation").length,
    successfulResponses: attempts.filter((attempt) => attempt.outcome === "succeeded").length,
    scoredResponses: attempts.filter((attempt) => attempt.score !== null).length,
    failed: attempts.filter((attempt) => attempt.outcome === "failed").length,
    unavailable: attempts.filter((attempt) => attempt.outcome === "unavailable").length,
    cancelled: attempts.filter((attempt) => attempt.outcome === "cancelled").length,
    interrupted: attempts.filter((attempt) => attempt.outcome === "interrupted").length,
    skipped: attempts.filter((attempt) => attempt.outcome === "skipped").length,
    unscoredSuccessfulResponses: attempts.filter((attempt) => attempt.outcome === "succeeded" && attempt.score === null).length,
    plannedPairs: pairs.size, scoredPairs, regressions,
    measuredRootCause: mode === "live" && scoredPairs > 0 ? { originalCorrect, preparedCorrect, denominatorPerSide: scoredPairs } : null,
    noRegression,
    reason: mode === "simulated-test" ? "Deterministic test simulation is not measured model quality."
      : regressions > 0 ? "At least one scored real pair regressed; incomplete pairs cannot erase that observation."
        : realComplete ? "All eligible real pairs were scored; this observation applies only to this small curated sample and explicit rubric."
        : "Real paired quality is unavailable/incomplete. Missing responses and unscored attempts are not assigned expected or zero scores.",
  });
}

export const TelemetryEventSchema = z.strictObject({
  schemaVersion: z.literal(1), mode: z.enum(["offline", "live", "simulated-test"]),
  side: AttemptSchema.shape.side, outcome: AttemptSchema.shape.outcome,
  gate: z.enum(["proceed", "gather-more-evidence"]),
  sufficiencyPercent: z.number().int().min(0).max(100),
  sufficiencyVerdict: z.enum(["insufficient", "partial", "sufficient"]),
  estimatedContextTokens: z.number().int().nonnegative(),
  actualInputTokens: z.number().int().nonnegative().nullable(),
  actualOutputTokens: z.number().int().nonnegative().nullable(),
  endToEndMs: z.number().nonnegative().nullable(),
  countedAgainstCap: z.boolean(),
});

export function localTelemetry(report: PairedEvaluationReport): z.infer<typeof TelemetryEventSchema>[] {
  return report.attempts.map((attempt) => {
    const fixture = report.fixtures.find((item) => item.id === attempt.fixtureId);
    if (fixture === undefined) throw new Error("An attempt references an absent bundled fixture report.");
    // Allowlist projection, not regex redaction. Never include IDs, hashes, model
    // names, paths, times, exception text, prompts, responses or arbitrary metadata.
    return TelemetryEventSchema.parse({
      schemaVersion: 1, mode: report.mode, side: attempt.side, outcome: attempt.outcome,
      gate: fixture.evidenceGate.decision,
      sufficiencyPercent: fixture.evidenceGate.sufficiency.percent,
      sufficiencyVerdict: fixture.evidenceGate.sufficiency.verdict,
      estimatedContextTokens: fixture[attempt.side].contextTokens.count,
      actualInputTokens: attempt.usage.inputTokens, actualOutputTokens: attempt.usage.outputTokens,
      endToEndMs: attempt.endToEndMs, countedAgainstCap: attempt.countedAgainstCap,
    });
  });
}

export function formatEvaluationReport(report: PairedEvaluationReport): string {
  const lines = [
    "# Context Overflow paired evaluation", "",
    `Mode: **${report.mode}**. Same configured model: **${report.scope.model === null ? "unavailable (not selected)" : ModelSchema.parse(report.scope.model)}**. Repeats: **${report.scope.repeatCount}**.`,
    `Fixture set: \`${report.fixtureVersion}\`; fingerprint: \`${report.fixtureSetFingerprint}\`.`,
    `Consent scope: \`${report.consentFingerprint}\`. Eligible requests: ${report.scope.eligibleRequestCount}; explicitly selected total cap: ${report.scope.maxCalls ?? "none"}.`,
    "Offline success measures pipeline properties only, never model quality. No live call occurs without separate explicit synthetic-only consent.", "",
    report.counting, "", report.latency, "",
    "| Fixture | Gates / readiness | V1 evidence sufficiency | Shadow v2 raw → prepared | Expected evidence | Exact provenance | Exact omissions | Estimated tokens (full payload) | Reduction |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.fixtures.map((fixture) => `| ${fixture.id} | ${fixture.gate.status} / ${fixture.readiness.status} | ${fixture.evidenceGate.sufficiency.percent}% ${fixture.evidenceGate.sufficiency.verdict} (${fixture.evidenceGate.decision}) | ${fixture.sufficiencyV2 === null ? "unavailable (legacy report)" : fixture.sufficiencyV2.status === "unavailable" ? `unavailable (${fixture.sufficiencyV2.reason})` : `${fixture.sufficiencyV2.report.composite.percent}% (${fixture.sufficiencyV2.report.effectiveVerdict})`} | ${fixture.gate.retainedEvidence}/${fixture.gate.expectedEvidence} | ${fixture.gate.provenanceExact}/${fixture.gate.provenanceChecked} | ${fixture.gate.exactOmissions}/${fixture.gate.omissionCount} | ${fixture.original.contextTokens.count} -> ${fixture.prepared.contextTokens.count} | ${(fixture.gate.reductionFraction * 100).toFixed(1)}%${fixture.gate.minimumReduction === null ? "" : " (target >=40%)"} |`),
    "", "## Pair outcomes", "",
    "| Order | Fixture / repeat | Side | Outcome | End-to-end ms | Actual input / output tokens | Rubric / 8 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...report.attempts.map((attempt) => `| ${attempt.order} | ${attempt.fixtureId} / ${attempt.repetition} | ${attempt.side} | ${attempt.outcome} | ${attempt.endToEndMs?.toFixed(1) ?? "unavailable"} | ${attempt.usage.status === "measured" ? `${attempt.usage.inputTokens} / ${attempt.usage.outputTokens}` : "unavailable"} | ${attempt.score?.total.toFixed(2) ?? "unavailable"} |`),
    "",
    `**Real no-regression result: ${report.aggregate.noRegression}.** ${report.aggregate.reason}`,
    `Scored pairs: ${report.aggregate.scoredPairs}/${report.aggregate.plannedPairs} planned (${report.scope.eligibleRequestCount / 2} eligible); successful/scored responses: ${report.aggregate.successfulResponses}/${report.aggregate.scoredResponses}; counted attempts: ${report.aggregate.countedAttempts}.`,
    `Newly counted in this invocation: ${report.aggregate.newlyCountedAttempts}; prompt requests (potentially sent): ${report.aggregate.promptRequests}, newly requested: ${report.aggregate.newlyRequestedPrompts}. Prior local attempts are labeled and never resent.`,
    `Failed: ${report.aggregate.failed}; unavailable: ${report.aggregate.unavailable}; cancelled: ${report.aggregate.cancelled}; interrupted: ${report.aggregate.interrupted}; skipped: ${report.aggregate.skipped}; successful but unscored: ${report.aggregate.unscoredSuccessfulResponses}.`,
    "", "## Evidence sufficiency and limitations", "",
    ...report.fixtures.flatMap((fixture) => [
      `**${fixture.id}: ${fixture.evidenceGate.sufficiency.statement}** Gate: ${fixture.evidenceGate.decision}. ${fixture.evidenceGate.reasons.join(" ")}`,
      fixture.sufficiencyV2 === null
        ? "Shadow v2 prepared score is unavailable for this legacy report."
        : fixture.sufficiencyV2.status === "unavailable"
          ? `Shadow v2 prepared score unavailable: ${fixture.sufficiencyV2.reason}.`
          : `Shadow v2 prepared score: ${fixture.sufficiencyV2.report.composite.percent}% (${fixture.sufficiencyV2.report.effectiveVerdict}); v1 remains enforcement authority.`,
      ...fixture.evidenceGate.sufficiency.namedButAbsent.map((entry) => `Named in the evidence but absent from the context: \`${entry.reference}\` (${entry.occurrences} reference(s)).`),
      ...fixture.gate.failures.map((failure) => `Gate failure: ${failure}`), "",
    ]),
    ...report.rubric.limitations.map((limitation) => `- ${limitation}`),
    "- Seed and temperature are not configurable in this transport; provider-internal retries/hidden framing are not observable. The evidence gate is not a model choice, a provider price or an automatic switch.",
    "- Ordinary user inputs still require the existing exact review approval. This separate allowance accepts only immutable bundled synthetic fixtures.",
    "- Local telemetry is a strict content-free allowlist. Local prompt/answer blobs and report previews are intentionally separate artifacts, not telemetry.",
    "", "## Attempt details", "",
  ];
  for (const attempt of report.attempts) {
    lines.push(`**${attempt.order}: ${attempt.fixtureId}, ${attempt.side}**`,
      attempt.reason ?? "A complete response was returned.",
      attempt.scoreUnavailableReason ?? `Rubric ${attempt.score?.version ?? "unavailable"}.`,
      `Usage: ${attempt.usage.reason ?? "Reported per-assistant usage, not the estimator."}`, "");
    if (attempt.response !== null) {
      const preview = safeDisplay(attempt.response.preview);
      const longest = Math.max(2, ...[...preview.matchAll(/`+/g)].map((match) => match[0].length));
      const fence = "`".repeat(longest + 1);
      lines.push(`Exact local answer: \`${attempt.response.handle}\`, ${attempt.response.utf8Bytes} bytes. Bounded display preview${attempt.response.previewTruncated ? " (truncated for display only)" : ""}:`,
        fence, preview, fence, "");
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function writeReports(report: PairedEvaluationReport, directory: string): Promise<{ json: string; markdown: string; telemetry: string }> {
  const scope = await LocalFileScope.open(directory);
  const suffix = randomUUID();
  const json = `report-${suffix}.json`;
  const markdown = `report-${suffix}.md`;
  const telemetry = `telemetry-${suffix}.json`;
  for (const [name, content] of [
    [json, `${JSON.stringify(report, null, 2)}\n`],
    [markdown, formatEvaluationReport(report)],
    [telemetry, `${JSON.stringify(localTelemetry(report), null, 2)}\n`],
  ] as const) {
    if (!await writeExclusive(scope, name, content)) {
      throw new EvaluationError("report-already-exists", "An immutable report name already exists. It was not replaced or claimed as a new report.");
    }
  }
  return { json: join(directory, json), markdown: join(directory, markdown), telemetry: join(directory, telemetry) };
}
