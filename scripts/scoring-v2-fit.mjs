import { pathToFileURL } from "node:url";
import {
  calibrationMetrics,
  fitConstrainedWeights,
  nestedRepositoryTimeSplits,
} from "../packages/eval/dist/index.js";
import { loadCalibrationCorpus } from "./scoring-v2-agreement.mjs";

export function fitCalibration(records, profile) {
  const relevant = records.filter((record) => record.profile === profile);
  const folds = nestedRepositoryTimeSplits(relevant).map((split) => {
    const weights = fitConstrainedWeights(split.train, profile);
    return {
      heldOutRepository: split.heldOutRepository,
      sizes: { train: split.train.length, validation: split.validation.length, test: split.test.length },
      weights,
      validation: calibrationMetrics(split.validation, weights),
      test: calibrationMetrics(split.test, weights),
    };
  });
  return {
    method: "constrained-monotone-ordinal-value-coordinate-search-with-nonnegative-sum-to-10000-weights-and-prior-shrinkage",
    profile,
    records: relevant.length,
    folds,
    limitations: [
      "Weights remain expert priors until a labeled multi-repository corpus supports calibration.",
      "Repository-held-out outer folds and forward-time inner splits prevent random-record leakage.",
      "The score is ordinal and nonprobabilistic; Brier score and expected calibration error are not reported.",
    ],
  };
}

async function main() {
  const path = process.argv[2];
  const profile = process.argv[3];
  if (!path || !profile) {
    throw new Error("Usage: node scripts/scoring-v2-fit.mjs <corpus.jsonl> <profile>");
  }
  process.stdout.write(`${JSON.stringify(fitCalibration(await loadCalibrationCorpus(path), profile), null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
