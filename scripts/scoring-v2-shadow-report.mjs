import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { PairedEvaluationReportSchema } from "../packages/eval/dist/index.js";

export function summarizeShadow(reportInput) {
  const report = PairedEvaluationReportSchema.parse(reportInput);
  const rows = report.fixtures.map((fixture) => ({
    fixture: fixture.id,
    profile: fixture.sufficiencyV2?.status === "scored" ? fixture.sufficiencyV2.report.profile : null,
    v1Percent: fixture.evidenceGate.sufficiency.percent,
    v1Verdict: fixture.evidenceGate.sufficiency.verdict,
    preparedV2Percent: fixture.sufficiencyV2?.status === "scored" ? fixture.sufficiencyV2.report.composite.percent : null,
    effectiveV2Verdict: fixture.sufficiencyV2?.status === "scored"
      ? fixture.sufficiencyV2.report.effectiveVerdict
      : fixture.sufficiencyV2?.reason ?? "legacy-report",
    caps: fixture.sufficiencyV2?.status === "scored" ? fixture.sufficiencyV2.report.caps.map((cap) => cap.id) : [],
    hardGates: fixture.sufficiencyV2?.status === "scored" ? fixture.sufficiencyV2.report.hardGates.map((gate) => gate.id) : [],
  }));
  const preparedScores = rows.flatMap((row) => row.preparedV2Percent === null ? [] : [row.preparedV2Percent]);
  return {
    mode: "shadow",
    enforcementAuthority: "v1",
    fixtures: rows,
    means: {
      v1Percent: rows.reduce((sum, row) => sum + row.v1Percent, 0) / rows.length,
      preparedV2Percent: preparedScores.length === 0
        ? null
        : preparedScores.reduce((sum, score) => sum + score, 0) / preparedScores.length,
    },
  };
}

async function main() {
  const path = process.argv[2];
  if (!path) throw new Error("Usage: node scripts/scoring-v2-shadow-report.mjs <evaluation-report.json>");
  process.stdout.write(`${JSON.stringify(summarizeShadow(JSON.parse(await readFile(path, "utf8"))), null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
