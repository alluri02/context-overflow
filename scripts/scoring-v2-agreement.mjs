import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  CalibrationRecordSchema,
  krippendorffAlphaOrdinal,
  weightedKappa,
} from "../packages/eval/dist/index.js";

export async function loadCalibrationCorpus(path) {
  const text = await readFile(path, "utf8");
  return text.split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line, index) => {
      try {
        return CalibrationRecordSchema.parse(JSON.parse(line));
      } catch (error) {
        throw new Error(`Invalid calibration record on line ${index + 1}.`, { cause: error });
      }
    });
}

export function agreementReport(records) {
  const parsed = records.map((record) => CalibrationRecordSchema.parse(record));
  const ratings = parsed.flatMap((record) => record.ratings);
  const exact = parsed.filter((record) =>
    new Set(record.ratings.map((rating) => rating.label)).size === 1).length;
  return {
    records: parsed.length,
    ratings: ratings.length,
    exactAgreement: parsed.length === 0 ? null : exact / parsed.length,
    weightedKappa: weightedKappa(parsed),
    krippendorffAlphaOrdinal: krippendorffAlphaOrdinal(parsed),
    marginals: Object.fromEntries([
      "insufficient", "triage-only", "conditional", "actionable", "strong",
    ].map((label) => [label, ratings.filter((rating) => rating.label === label).length])),
  };
}

async function main() {
  const path = process.argv[2];
  if (!path) throw new Error("Usage: node scripts/scoring-v2-agreement.mjs <corpus.jsonl>");
  process.stdout.write(`${JSON.stringify(agreementReport(await loadCalibrationCorpus(path)), null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
