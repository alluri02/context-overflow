import { build } from "esbuild";
import { chmod, cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { writeUpdateState } from "./update-package-utils.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const pluginManifest = JSON.parse(await readFile(join(root, "plugin.json"), "utf8"));
const destination = join(root, "dist", "context-overflow");
await rm(destination, { recursive: true, force: true });
await mkdir(join(destination, "runtime"), { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: {
    mcp: "apps/plugin/dist/main.js",
    cli: "apps/cli/dist/main.js",
    "copilot-worker": "apps/plugin/dist/copilot-worker.js",
    "extension-runtime": "apps/plugin/dist/extension-runtime.js",
  },
  outdir: join(destination, "runtime"),
  outExtension: { ".js": ".mjs" },
  bundle: true, platform: "node", format: "esm", target: "node24",
  metafile: true, sourcemap: false, legalComments: "eof", logLevel: "warning",
  banner: { js: 'import { createRequire as __bundleCreateRequire } from "node:module"; const require = __bundleCreateRequire(import.meta.url);' },
  plugins: [{
    name: "stdio-only-copilot-sdk",
    setup(bundler) {
      bundler.onResolve({ filter: /^\.\/ffiRuntimeHost\.js$/ }, (args) => {
        if (args.importer.replaceAll("\\", "/").endsWith("/@github/copilot-sdk/dist/client.js")) {
          return { path: "ffi-disabled", namespace: "stdio-only" };
        }
        return undefined;
      });
      // Deliberately exclude the unused native FFI transport, not a provider
      // fallback. The only supported SDK connection is an explicit stdio path.
      bundler.onLoad({ filter: /.*/, namespace: "stdio-only" }, () => ({
        contents: 'export class FfiRuntimeHost { constructor() { throw new Error("This Context Overflow bundle supports only explicit stdio Copilot runtimes, not FFI."); } }',
        loader: "js",
      }));
    },
  }],
});

const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
for (const output of Object.values(result.metafile.outputs)) {
  for (const imported of output.imports) {
    if (imported.external && !builtins.has(imported.path)) {
      throw new Error(`Unbundled runtime import: ${imported.path}`);
    }
  }
}
for (const name of ["plugin.json", "agency.json", "mcp.json", "LICENSE", "PLUGIN.md", "EVALUATION.md", "DEMO.md", "skills"]) {
  await cp(join(root, name), join(destination, name), { recursive: true, errorOnExist: true, force: false });
}
await cp(
  join(root, "apps", "plugin", "copilot-extension", "context-overflow"),
  join(destination, "com.github.copilot", "extensions", "context-overflow"),
  { recursive: true, errorOnExist: true, force: false },
);
await cp(join(root, "apps", "preview", "dist", "client"), join(destination, "client"), { recursive: true });
await writeFile(join(destination, "package.json"), `${JSON.stringify({
  name: "context-overflow-local-plugin", version: pluginManifest.version, private: true,
  type: "module", license: "Apache-2.0", engines: { node: ">=24.13.1 <25" },
}, null, 2)}\n`);
await writeFile(
  join(destination, "context-overflow.cmd"),
  '@echo off\r\nnode "%~dp0runtime\\cli.mjs" %*\r\n',
);
await writeFile(
  join(destination, "context-overflow"),
  '#!/usr/bin/env sh\nexec node "$(dirname "$0")/runtime/cli.mjs" "$@"\n',
);
if (process.platform !== "win32") await chmod(join(destination, "context-overflow"), 0o755);

const packages = new Map();
async function includePackage(path) {
  let directory = (await stat(path)).isDirectory() ? path : dirname(path);
  while (directory.startsWith(join(root, "node_modules") + sep)) {
    let manifest;
    try {
      manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      directory = dirname(directory);
      continue;
    }
    // ESM subdirectories may contain only a type marker, not a package license.
    if (typeof manifest.name !== "string" || typeof manifest.version !== "string") {
      directory = dirname(directory);
      continue;
    }
    packages.set(`${manifest.name}@${manifest.version}`, { directory, manifest });
    return;
  }
  throw new Error(`Cannot identify bundled dependency license: ${relative(root, path)}`);
}
for (const path of Object.keys(result.metafile.inputs)) {
  if (path.replaceAll("\\", "/").includes("node_modules/")) {
    await includePackage(resolve(root, path));
  }
}
// Vite's client asset build does not emit an esbuild metafile.
for (const name of ["react", "react-dom", "scheduler", "vite"]) {
  await includePackage(join(root, "node_modules", name));
}
const notices = ["Context Overflow - bundled third-party notices", "Original project license: LICENSE", ""];
const inventory = [];
for (const [id, { directory, manifest }] of [...packages].sort(([left], [right]) => left.localeCompare(right))) {
  const files = (await readdir(directory)).filter((name) => /^(?:licen[sc]e|notice|copying)(?:[._-].*)?$/i.test(name)).sort();
  const sdkNotice = manifest.name === "@github/copilot-sdk" && manifest.version === "1.0.13";
  if (files.length === 0 && !sdkNotice) {
    throw new Error(`Missing license text for bundled dependency ${id}; do not distribute without its required notice.`);
  }
  notices.push("=".repeat(72), id, `Declared license: ${JSON.stringify(manifest.license)}`, "");
  for (const name of files) {
    notices.push(`--- ${name} ---`, await readFile(join(directory, name), "utf8"), "");
  }
  if (sdkNotice) {
    notices.push("MIT notice from github/copilot-sdk @ f13e4a2cc7e4e220974d2333142234e162a3252e:",
      await readFile(join(root, "licenses", "copilot-sdk-LICENSE.txt"), "utf8"), "");
  }
  inventory.push({ name: manifest.name, version: manifest.version, license: manifest.license });
}
await writeFile(join(destination, "THIRD_PARTY_NOTICES.txt"), `${notices.join("\n")}\n`);
await writeFile(join(destination, "runtime-dependencies.json"), `${JSON.stringify(inventory, null, 2)}\n`);
await writeUpdateState(destination, pluginManifest.version);
process.stdout.write("Built Agent Plugins 1.0 artifact: dist/context-overflow (Node 24; no npm install at runtime).\n");
