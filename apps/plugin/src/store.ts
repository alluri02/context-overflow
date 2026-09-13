import { isWithin } from "@context-overflow/intake";
import { FileSystemStore } from "@context-overflow/retrieval";
import type { RuntimeConfig } from "./config.js";
import { PluginError } from "./errors.js";

export async function openConfiguredStore(config: RuntimeConfig, signal?: AbortSignal, create = false) {
  signal?.throwIfAborted();
  await config.storeParent.check();
  const store = await FileSystemStore.open(config.value.store, { create });
  if (isWithin(config.pluginRoot, store.directory)) {
    throw new PluginError("unsafe-store-location", "Case state must remain outside the installed plugin.");
  }
  signal?.throwIfAborted();
  return store;
}
