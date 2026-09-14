import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The packaged plugin installs this extension at
// <pluginRoot>/com.github.copilot/extensions/context-overflow, so its bundled runtime is
// three levels up. The source checkout keeps it at
// <repoRoot>/apps/plugin/copilot-extension/context-overflow, one level deeper.
export function runtimeCandidates(extensionDirectory) {
  const packagedRoot = resolve(extensionDirectory, "..", "..", "..");
  const checkoutRoot = resolve(packagedRoot, "..");
  return [
    resolve(packagedRoot, "runtime", "extension-runtime.mjs"),
    resolve(checkoutRoot, "dist", "context-overflow", "runtime", "extension-runtime.mjs"),
  ];
}

export async function resolveExtensionRuntime(extensionDirectory, importModule) {
  const candidates = runtimeCandidates(extensionDirectory);
  for (const candidate of candidates) {
    try {
      await access(candidate);
    } catch {
      continue;
    }
    // A runtime that exists but fails to load must report its own error rather than
    // being reported as a missing build.
    return importModule(candidate);
  }
  throw new Error(`Build the Context Overflow plugin before using its canvas or write gate: run "npm run build" in the plugin checkout. Looked for ${candidates.join(" and ")}.`);
}

export function createRuntimeLoader(extensionDirectory, importModule = (path) => import(pathToFileURL(path).href)) {
  let pending = null;
  return () => {
    if (pending === null) {
      pending = resolveExtensionRuntime(extensionDirectory, importModule).catch((error) => {
        // Never cache the failure: a rebuild during the session must be able to recover
        // instead of withholding every later paste and durable action.
        pending = null;
        throw error;
      });
    }
    return pending;
  };
}
