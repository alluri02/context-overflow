import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const fixtureRoot = resolve(scriptDirectory, "..", "fixtures", "pipeline-pivot");
const manifestPath = resolve(fixtureRoot, "manifest.json");

async function loadManifest() {
  return JSON.parse(await readFile(manifestPath, "utf8"));
}

function usage() {
  return [
    "Usage:",
    "  node scripts/pipeline-demo.mjs list",
    "  node scripts/pipeline-demo.mjs show <case-id>",
    "  node scripts/pipeline-demo.mjs paste <case-id>",
  ].join("\n");
}

function isInitialSource(source) {
  return source.role === "test-output" || source.role.startsWith("captured-");
}

function namedSources(scenario) {
  return scenario.sources
    .filter((source) => source.role !== "task"
      && !isInitialSource(source)
      && source.role !== "resolved-control")
    .map((source) => source.displayName);
}

async function showCase(scenario) {
  const task = scenario.task.text;
  const initialSources = scenario.sources.filter(isInitialSource);
  const sourceText = await Promise.all(initialSources.map(async (source) => ({
    displayName: source.displayName,
    content: await readFile(resolve(fixtureRoot, source.path), "utf8"),
  })));
  const paste = [
    task,
    ...sourceText.map(({ content }) => content),
  ].join("\n");
  const files = [...new Set(namedSources(scenario))];
  process.stdout.write(`case: ${scenario.id}\n`);
  process.stdout.write("exact synthetic paste:\n");
  process.stdout.write(paste);
  if (!paste.endsWith("\n")) process.stdout.write("\n");
  process.stdout.write("named files to add:\n");
  for (const file of files) process.stdout.write(`- ${file}\n`);
}

async function pasteCase(scenario) {
  const initialSources = scenario.sources.filter(isInitialSource);
  const sourceText = await Promise.all(initialSources.map(async (source) =>
    readFile(resolve(fixtureRoot, source.path), "utf8")));
  const paste = [scenario.task.text, ...sourceText].join("\n");
  process.stdout.write(paste);
  if (!paste.endsWith("\n")) process.stdout.write("\n");
}

async function main(args) {
  const manifest = await loadManifest();
  if (args.length === 1 && args[0] === "list") {
    process.stdout.write(`${manifest.scenarios.map(({ id }) => id).join("\n")}\n`);
    return;
  }
  if (args.length === 2 && (args[0] === "show" || args[0] === "paste")) {
    const scenario = manifest.scenarios.find(({ id }) => id === args[1]);
    if (scenario === undefined) {
      throw new Error(`Unknown pipeline case: ${args[1]}`);
    }
    if (args[0] === "show") await showCase(scenario);
    else await pasteCase(scenario);
    return;
  }
  throw new Error(usage());
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
