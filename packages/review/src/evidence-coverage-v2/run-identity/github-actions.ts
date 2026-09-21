import type { RunIdentityProvider } from "../ports.js";
import { capturedRevision, environmentValue } from "./facts.js";

export const githubActionsRunIdentityProvider = Object.freeze({
  id: "github-actions-run-identity",
  version: "github-actions-run-identity-v2",
  async parse(input, signal) {
    signal.throwIfAborted();
    const provider = environmentValue(input, ["provider", "ci_provider"]);
    const runId = environmentValue(input, ["GITHUB_RUN_ID"]);
    if (provider !== "github-actions" && runId === null) return null;
    const repository = environmentValue(input, ["GITHUB_REPOSITORY"]);
    const ref = environmentValue(input, ["GITHUB_REF"]);
    const sha = environmentValue(input, ["GITHUB_SHA"]) ?? capturedRevision(input);
    const workflow = environmentValue(input, ["GITHUB_WORKFLOW"]);
    const attempt = environmentValue(input, ["GITHUB_RUN_ATTEMPT"]);
    const job = environmentValue(input, ["GITHUB_JOB"]);
    const capturedAt = environmentValue(input, ["captured_at"]);
    if ([repository, ref, sha, workflow, runId, attempt, job, capturedAt]
      .every((value) => value === null)) return null;
    return {
      provider: "github-actions",
      repository,
      ref,
      sha,
      workflow,
      runId,
      attempt,
      job,
      capturedAt,
    };
  },
} satisfies RunIdentityProvider);
