import { pathToFileURL } from "node:url";
import { clusterBootstrap, extendedSensitivityAnalysis, priorWeights } from "../packages/eval/dist/index.js";
import { loadCalibrationCorpus } from "./scoring-v2-agreement.mjs";

export function sensitivityReport(records, profile, stepBps = 100) {
  const relevant = records.filter((record) => record.profile === profile);
  return {
    profile,
    records: relevant.length,
    stepBps,
    perturbations: extendedSensitivityAnalysis(relevant, priorWeights(profile), stepBps),
    clusterBootstrap: relevant.length === 0 ? null : clusterBootstrap(relevant, priorWeights(profile)),
    interpretation: "Verdict stability is descriptive sensitivity, not evidence that the priors are empirically optimal.",
  };
}

async function main() {
  const path = process.argv[2];
  const profile = process.argv[3];
  const stepBps = process.argv[4] === undefined ? 100 : Number(process.argv[4]);
  if (!path || !profile || !Number.isInteger(stepBps) || stepBps <= 0) {
    throw new Error("Usage: node scripts/scoring-v2-sensitivity.mjs <corpus.jsonl> <profile> [step-bps]");
  }
  process.stdout.write(`${JSON.stringify(sensitivityReport(await loadCalibrationCorpus(path), profile, stepBps), null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
