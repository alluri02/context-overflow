import type { RunIdentityProvider } from "../ports.js";
import { capturedRevision, environmentValue } from "./facts.js";

export const azurePipelinesRunIdentityProvider = Object.freeze({
  id: "azure-pipelines-run-identity",
  version: "azure-pipelines-run-identity-v2",
  async parse(input, signal) {
    signal.throwIfAborted();
    const provider = environmentValue(input, ["provider", "ci_provider"]);
    const runId = environmentValue(input, ["BUILD_BUILDID", "Build.BuildId"]);
    if (provider !== "azure-pipelines" && runId === null) return null;
    const repository = environmentValue(input, ["BUILD_REPOSITORY_NAME", "Build.Repository.Name"]);
    const ref = environmentValue(input, ["BUILD_SOURCEBRANCH", "Build.SourceBranch"]);
    const sha = environmentValue(input, ["BUILD_SOURCEVERSION", "Build.SourceVersion"])
      ?? capturedRevision(input);
    const workflow = environmentValue(input, ["BUILD_DEFINITIONNAME", "Build.DefinitionName"]);
    const attempt = environmentValue(input, ["SYSTEM_JOBATTEMPT", "System.JobAttempt"]);
    const job = environmentValue(input, ["SYSTEM_JOBDISPLAYNAME", "System.JobDisplayName"]);
    const capturedAt = environmentValue(input, ["captured_at"]);
    if ([repository, ref, sha, workflow, runId, attempt, job, capturedAt]
      .every((value) => value === null)) return null;
    return {
      provider: "azure-pipelines",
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
