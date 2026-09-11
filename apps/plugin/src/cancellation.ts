import type { ReviewStore } from "@context-overflow/retrieval";

export function cancellableStore(store: ReviewStore, signal: AbortSignal): ReviewStore {
  async function call<T>(operation: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const result = await operation();
    signal.throwIfAborted();
    return result;
  }
  return {
    getBlob: (handle) => call(() => store.getBlob(handle)),
    putBlob: (bytes) => call(() => store.putBlob(bytes)),
    getPackage: (handle) => call(() => store.getPackage(handle)),
    putPackage: (handle, bytes) => call(() => store.putPackage(handle, bytes)),
    readJournal: (kind, handle) => call(() => store.readJournal(kind, handle)),
    appendJournal: (kind, handle, expected, bytes) => call(() => store.appendJournal(kind, handle, expected, bytes)),
  };
}
