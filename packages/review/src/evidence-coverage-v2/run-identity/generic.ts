import type { RunIdentity, RunIdentityProvider } from "../ports.js";
import { capturedRevision, environmentValue } from "./facts.js";

export const genericRunIdentityProvider = Object.freeze({
  id: "generic-run-identity",
  version: "generic-run-identity-v2",
  async parse(input, signal): Promise<RunIdentity | null> {
    signal.throwIfAborted();
    const provider = environmentValue(input, ["provider", "ci_provider"]);
    if (provider !== null && provider !== "generic") return null;
    const runId = environmentValue(input, ["run_id", "ci_run_id"]);
    const job = environmentValue(input, ["job", "job_name"]);
    const workflow = environmentValue(input, ["workflow", "workflow_name"]);
    const sha = environmentValue(input, ["sha", "commit", "revision"])
      ?? capturedRevision(input);
    const ref = environmentValue(input, ["ref", "branch"]);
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
      attempt: environmentValue(input, ["attempt"]),
      job,
      capturedAt: environmentValue(input, ["captured_at"]),
    };
  },
} satisfies RunIdentityProvider);
