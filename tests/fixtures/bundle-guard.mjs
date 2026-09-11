import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve, sep } from "node:path";

// Test-only module boundary: checkout sources and development dependencies cannot
// be loaded, even when this external-copy smoke runs on the development machine.
const root = pathToFileURL(resolve(process.env.CONTEXT_OVERFLOW_TEST_BUNDLE) + sep).href;
registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    if (!result.url.startsWith("node:") && !result.url.startsWith(root)) {
      throw new Error("External bundle attempted to load a checkout or development dependency.");
    }
    return result;
  },
});
