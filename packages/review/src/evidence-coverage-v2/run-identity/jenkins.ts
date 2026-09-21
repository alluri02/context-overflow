import type { RunIdentityProvider } from "../ports.js";
import { capturedRevision, environmentValue } from "./facts.js";

export const jenkinsRunIdentityProvider = Object.freeze({
  id: "jenkins-run-identity",
  version: "jenkins-run-identity-v2",
  async parse(input, signal) {
    signal.throwIfAborted();
    const provider = environmentValue(input, ["provider", "ci_provider"]);
    const runId = environmentValue(input, ["BUILD_NUMBER"]);
    if (provider !== "jenkins" && runId === null) return null;
    const repository = environmentValue(input, ["GIT_URL"]);
    const ref = environmentValue(input, ["GIT_BRANCH"]);
    const sha = environmentValue(input, ["GIT_COMMIT"]) ?? capturedRevision(input);
    const workflow = environmentValue(input, ["JOB_NAME"]);
    const attempt = environmentValue(input, ["BUILD_ATTEMPT"]);
    const job = environmentValue(input, ["JOB_NAME"]);
    const capturedAt = environmentValue(input, ["BUILD_ID", "captured_at"]);
    if ([repository, ref, sha, workflow, runId, attempt, job, capturedAt]
      .every((value) => value === null)) return null;
    return {
      provider: "jenkins",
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
