import type { RunIdentity, RunIdentityProvider } from "../ports.js";

function capture(content: string, pattern: RegExp): string | null {
  return pattern.exec(content)?.[1] ?? null;
}

export const genericRunIdentityProvider = Object.freeze({
  id: "generic-run-identity",
  version: "generic-run-identity-v1",
  async parse(input, signal): Promise<RunIdentity | null> {
    signal.throwIfAborted();
    const content = input.sources.map(({ content: value }) => value).join("\n");
    const runId = capture(content, /\b(?:ci\s+run|run\s+id|run)\s*[:#]?\s*([A-Za-z0-9._-]+)/i);
    const job = capture(content, /\bjob\s*[:#]?\s*([A-Za-z0-9._-]+)/i);
    const workflow = capture(content, /\bworkflow\s*[:#]?\s*([A-Za-z0-9._-]+)/i);
    const sha = capture(content, /\b(?:commit|sha|revision)\s*[:=]\s*([0-9a-f]{7,64})\b/i);
    const ref = capture(content, /\b(?:ref|branch)\s*[:=]\s*([A-Za-z0-9._/-]+)/i);
    if ([runId, job, workflow, sha, ref].every((value) => value === null)) {
      return null;
    }
    return {
      provider: "generic",
      repository: null,
      ref,
      sha,
      workflow,
      runId,
      attempt: capture(content, /\battempt\s*[:#]?\s*([A-Za-z0-9._-]+)/i),
      job,
      capturedAt: capture(content, /\b(\d{4}-\d{2}-\d{2}T[0-9:.+-]+Z?)\b/),
    };
  },
} satisfies RunIdentityProvider);
