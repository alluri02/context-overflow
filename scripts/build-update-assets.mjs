import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
  listBundleFiles,
  makeDeltaPackage,
  makeFullPackage,
  updateProduct,
  updateSchemaVersion,
  writePackage,
} from "./update-package-utils.mjs";

function argumentsFrom(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const name = argv[index];
    if (!name?.startsWith("--")) throw new Error(`Unexpected argument: ${name}`);
    const value = argv[++index];
    if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for ${name}`);
    result[name.slice(2)] = value;
  }
  return result;
}

async function bundleVersion(root) {
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  if (manifest.name !== "context-overflow-local-plugin" || typeof manifest.version !== "string") {
    throw new Error(`${root} is not a built Context Overflow plugin artifact.`);
  }
  return manifest.version;
}

const args = argumentsFrom(process.argv.slice(2));
const currentRoot = resolve(args.current ?? "dist/context-overflow");
const output = resolve(args.out ?? "dist/update-assets");
const version = await bundleVersion(currentRoot);
const channel = args.channel ?? "stable";
if (channel !== "stable" && channel !== "preview") throw new Error("--channel must be stable or preview.");
const baseUrl = new URL(args["base-url"] ?? `https://github.com/alluri02/context-overflow/releases/download/v${version}/`);
if (baseUrl.protocol !== "https:") throw new Error("--base-url must use HTTPS.");
if (!baseUrl.pathname.endsWith("/")) throw new Error("--base-url must end with /.");
const releasedAt = args["released-at"] ?? new Date().toISOString();
if (!Number.isFinite(Date.parse(releasedAt))) throw new Error("--released-at must be an ISO-8601 timestamp.");

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const files = await listBundleFiles(currentRoot);
const fullName = `context-overflow-${version}-full.json`;
const full = await makeFullPackage(currentRoot, version, files);
const fullDigest = await writePackage(join(output, fullName), full);
const deltas = [];

if (args.previous !== undefined) {
  const previousRoot = resolve(args.previous);
  const previousVersion = await bundleVersion(previousRoot);
  const deltaName = `context-overflow-${previousVersion}-to-${version}.json`;
  const delta = await makeDeltaPackage(previousRoot, previousVersion, currentRoot, version, files);
  const digest = await writePackage(join(output, deltaName), delta);
  deltas.push({
    fromVersion: previousVersion,
    url: new URL(deltaName, baseUrl).href,
    ...digest,
  });
}

const manifest = {
  schemaVersion: updateSchemaVersion,
  product: updateProduct,
  channel,
  version,
  releasedAt,
  files,
  full: {
    url: new URL(fullName, baseUrl).href,
    ...fullDigest,
  },
  deltas,
};
const manifestName = channel === "stable" ? "update-manifest.json" : "update-manifest-preview.json";
await writeFile(join(output, manifestName), `${JSON.stringify(manifest, null, 2)}\n`);
process.stdout.write(
  `Built ${channel} update assets for ${version} in ${basename(output)} (${deltas.length} delta, 1 full).\n`,
);
