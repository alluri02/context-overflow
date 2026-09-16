import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { PairedEvaluationReportSchema } from "../packages/eval/dist/index.js";

export function summarizeShadow(reportInput) {
  const report = PairedEvaluationReportSchema.parse(reportInput);
  const rows = report.fixtures.map((fixture) => ({
    fixture: fixture.id,
    profile: fixture.sufficiencyV2.raw.profile,
    v1Percent: fixture.evidenceGate.sufficiency.percent,
    v1Verdict: fixture.evidenceGate.sufficiency.verdict,
    rawV2Percent: fixture.sufficiencyV2.raw.composite.percent,
    preparedV2Percent: fixture.sufficiencyV2.prepared?.composite.percent ?? null,
    effectiveV2Verdict: fixture.sufficiencyV2.prepared?.effectiveVerdict ?? fixture.sufficiencyV2.raw.effectiveVerdict,
    rawPreparedDelta: fixture.sufficiencyV2.delta?.percentDelta ?? null,
    caps: fixture.sufficiencyV2.prepared?.caps.map((cap) => cap.id) ?? fixture.sufficiencyV2.raw.caps.map((cap) => cap.id),
    hardGates: fixture.sufficiencyV2.prepared?.hardGates.map((gate) => gate.id) ?? fixture.sufficiencyV2.raw.hardGates.map((gate) => gate.id),
  }));
  return {
    mode: "shadow",
    enforcementAuthority: "v1",
    fixtures: rows,
    means: {
      v1Percent: rows.reduce((sum, row) => sum + row.v1Percent, 0) / rows.length,
      rawV2Percent: rows.reduce((sum, row) => sum + row.rawV2Percent, 0) / rows.length,
      preparedV2Percent: rows.reduce((sum, row) => sum + (row.preparedV2Percent ?? 0), 0) / rows.length,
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
