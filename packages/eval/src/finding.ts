import { z } from "zod";
import { EvaluationError, PairedEvaluationReportSchema } from "./contracts.js";
import type { PairedEvaluationReport } from "./contracts.js";

const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const ModelOutcomeSchema = z.strictObject({
  model: z.string().min(1),
  mode: z.enum(["offline", "live", "simulated-test"]),
  preparedCorrect: Count,
  originalCorrect: Count,
  scoredFixtures: Count,
});

export const PreparedCaseFindingSchema = z.strictObject({
  kind: z.literal("prepared-case-finding"),
  schemaVersion: z.literal(1),
  status: z.enum(["measured", "unavailable"]),
  statement: z.string().min(1),
  reason: z.string().min(1),
  reference: ModelOutcomeSchema.nullable(),
  comparisons: z.array(ModelOutcomeSchema),
  comparableFixtures: Count,
  matchedWithPreparedCase: Count,
  matchedWithoutPreparedCase: Count,
  bothFailedWithoutPreparedCase: Count,
  limitations: z.array(z.string().min(1)).min(1),
});

export type PreparedCaseFinding = z.infer<typeof PreparedCaseFindingSchema>;

const LIMITATIONS = [
  "This is an observation over a small curated synthetic fixture set and one explicit rubric, not a benchmark result.",
  "It does not recommend, rank or switch models. Context Overflow never selects a model.",
  "Unscored, failed, cancelled and interrupted attempts are excluded, never counted as correct or incorrect.",
  "A finding is only produced from live measured runs of the same fixtures with the same repeats.",
];

type SideOutcome = Map<string, boolean | null>;

// A fixture counts for a side only when every repeat on that side was scored.
function outcomesFor(report: PairedEvaluationReport, side: "original" | "prepared"): SideOutcome {
  const outcomes: SideOutcome = new Map();
  for (const fixture of report.fixtures) {
    const attempts = report.attempts.filter((attempt) => attempt.fixtureId === fixture.id && attempt.side === side);
    const scored = attempts.filter((attempt) => attempt.score !== null);
    outcomes.set(fixture.id, scored.length === attempts.length && scored.length > 0
      ? scored.every((attempt) => attempt.score?.rootCauseCorrect === true)
      : null);
  }
  return outcomes;
}

function outcomeOf(report: PairedEvaluationReport): z.infer<typeof ModelOutcomeSchema> {
  const prepared = outcomesFor(report, "prepared");
  const original = outcomesFor(report, "original");
  return ModelOutcomeSchema.parse({
    model: report.scope.model ?? "unavailable (no model selected)",
    mode: report.mode,
    preparedCorrect: [...prepared.values()].filter((value) => value === true).length,
    originalCorrect: [...original.values()].filter((value) => value === true).length,
    scoredFixtures: [...prepared.values()].filter((value) => value !== null).length,
  });
}

function unavailable(reason: string, reports: readonly PairedEvaluationReport[]): PreparedCaseFinding {
  return PreparedCaseFindingSchema.parse({
    kind: "prepared-case-finding", schemaVersion: 1, status: "unavailable",
    statement: "No prepared-case finding is available from these reports.",
    reason,
    reference: reports[0] === undefined ? null : outcomeOf(reports[0]),
    comparisons: reports.slice(1).map(outcomeOf),
    comparableFixtures: 0, matchedWithPreparedCase: 0, matchedWithoutPreparedCase: 0, bothFailedWithoutPreparedCase: 0,
    limitations: LIMITATIONS,
  });
}

// Routing is not a feature here. Whether a prepared case closes a model gap is an
// observation, produced only from real measured runs and never from an offline estimate.
export function comparePreparedCase(input: readonly unknown[]): PreparedCaseFinding {
  const reports = input.map((value) => {
    const parsed = PairedEvaluationReportSchema.safeParse(value);
    if (!parsed.success) {
      throw new EvaluationError("invalid-evaluation-report", "Every input must be a complete paired evaluation report produced by this tool.");
    }
    return parsed.data;
  });
  const reference = reports[0];
  if (reference === undefined || reports.length < 2) {
    return unavailable("A finding compares at least two reports over the same fixtures.", reports);
  }
  if (reports.some((report) => report.mode !== "live")) {
    return unavailable("Offline and simulated reports contain no model answers; a finding requires live measured runs.", reports);
  }
  const models = reports.map((report) => report.scope.model);
  if (new Set(models).size !== models.length || models.some((model) => model === null)) {
    return unavailable("Each report must declare a distinct concrete model.", reports);
  }
  if (reports.some((report) => report.fixtureSetFingerprint !== reference.fixtureSetFingerprint
    || report.scope.repeatCount !== reference.scope.repeatCount
    || JSON.stringify(report.scope.selectedFixtures) !== JSON.stringify(reference.scope.selectedFixtures))) {
    return unavailable("Reports must cover the same fixture set, selection and repeat count to be comparable.", reports);
  }
  const referencePrepared = outcomesFor(reference, "prepared");
  const referenceOriginal = outcomesFor(reference, "original");
  const comparisons = reports.slice(1);
  let comparable = 0;
  let matchedPrepared = 0;
  let matchedOriginal = 0;
  let bothFailed = 0;
  for (const fixtureId of reference.scope.selectedFixtures) {
    const referencePreparedValue = referencePrepared.get(fixtureId);
    const referenceOriginalValue = referenceOriginal.get(fixtureId);
    if (referencePreparedValue == null || referenceOriginalValue == null) {
      continue;
    }
    const preparedValues = comparisons.map((report) => outcomesFor(report, "prepared").get(fixtureId));
    const originalValues = comparisons.map((report) => outcomesFor(report, "original").get(fixtureId));
    if (preparedValues.some((value) => value == null) || originalValues.some((value) => value == null)) {
      continue;
    }
    comparable += 1;
    if (referencePreparedValue && preparedValues.every((value) => value === true)) matchedPrepared += 1;
    if (referenceOriginalValue === originalValues.every((value) => value === true) && referenceOriginalValue) matchedOriginal += 1;
    if (!referenceOriginalValue && originalValues.every((value) => value === false)) bothFailed += 1;
  }
  if (comparable === 0) {
    return unavailable("No fixture was fully scored on every side of every report.", reports);
  }
  const names = comparisons.map((report) => report.scope.model).join(", ");
  return PreparedCaseFindingSchema.parse({
    kind: "prepared-case-finding", schemaVersion: 1, status: "measured",
    statement: `With a prepared case, ${names} matched ${reference.scope.model} on ${matchedPrepared} of ${comparable} diagnoses. Without it, both failed on ${bothFailed} of ${comparable}.`,
    reason: "Both sides of every counted fixture were scored in live measured runs over the same fixture set and repeat count.",
    reference: outcomeOf(reference),
    comparisons: comparisons.map(outcomeOf),
    comparableFixtures: comparable,
    matchedWithPreparedCase: matchedPrepared,
    matchedWithoutPreparedCase: matchedOriginal,
    bothFailedWithoutPreparedCase: bothFailed,
    limitations: LIMITATIONS,
  });
}

export function formatFinding(finding: PreparedCaseFinding): string {
  return [
    "# Prepared-case finding",
    "",
    finding.status === "measured" ? `**${finding.statement}**` : finding.statement,
    "",
    finding.reason,
    "",
    "| Model | Mode | Correct with prepared case | Correct from raw sources | Scored fixtures |",
    "| --- | --- | --- | --- | --- |",
    ...[finding.reference, ...finding.comparisons].filter((outcome) => outcome !== null)
      .map((outcome) => `| ${outcome.model} | ${outcome.mode} | ${outcome.preparedCorrect} | ${outcome.originalCorrect} | ${outcome.scoredFixtures} |`),
    "",
    ...finding.limitations.map((limitation) => `- ${limitation}`),
    "",
  ].join("\n");
}
