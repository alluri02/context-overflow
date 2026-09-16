import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyWorkflow } from "../packages/classifiers/dist/index.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtureRoot = join(root, "fixtures", "workflow");
const manifest = JSON.parse(await readFile(join(fixtureRoot, "goldens.json"), "utf8"));
let failures = 0;

for (const golden of manifest.cases) {
  const paste = await readFile(join(fixtureRoot, golden.file), "utf8");
  const separator = paste.search(/\r?\n\r?\n/);
  if (separator < 0) throw new Error(`${golden.id}: expected a blank line after the task.`);
  const request = paste.slice(0, separator).trim();
  const content = paste.slice(separator).trim();
  const lineCount = paste.split(/\r\n|\n|\r/).length;
  const actual = classifyWorkflow({
    request,
    sources: [{ id: golden.id, name: golden.file, content }],
  });
  const passed = lineCount >= 40
    && actual.label === golden.expected.label
    && actual.decisionType === golden.expected.decisionType
    && actual.ambiguous === golden.expected.ambiguous;
  failures += passed ? 0 : 1;
  console.log([
    passed ? "PASS" : "FAIL",
    golden.id,
    `${lineCount} lines`,
    `${actual.label} @ ${Math.round(actual.confidence * 100)}%`,
    actual.decisionType,
    actual.ambiguous ? "ambiguous" : "decisive",
  ].join(" | "));
  if (!passed) console.log(`  expected ${JSON.stringify(golden.expected)}`);
}

if (failures > 0) process.exitCode = 1;