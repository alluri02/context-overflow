import type { RunIdentityProvider } from "../ports.js";

function value(content: string, key: string): string | null {
  return new RegExp(`\\b${key.replace(".", "\\.")}\\s*[:=]\\s*([^\\s]+)`, "i")
    .exec(content)?.[1] ?? null;
}

export const azurePipelinesRunIdentityProvider = Object.freeze({
  id: "azure-pipelines-run-identity",
  version: "azure-pipelines-run-identity-v1",
  async parse(input, signal) {
    signal.throwIfAborted();
    const content = input.sources.map(({ content: source }) => source).join("\n");
    if (!/BUILD_BUILDID|Build\.BuildId|azure pipelines/i.test(content)) return null;
    return {
      provider: "azure-pipelines",
      repository: value(content, "BUILD_REPOSITORY_NAME")
        ?? value(content, "Build.Repository.Name"),
      ref: value(content, "BUILD_SOURCEBRANCH") ?? value(content, "Build.SourceBranch"),
      sha: value(content, "BUILD_SOURCEVERSION") ?? value(content, "Build.SourceVersion"),
      workflow: value(content, "BUILD_DEFINITIONNAME") ?? value(content, "Build.DefinitionName"),
      runId: value(content, "BUILD_BUILDID") ?? value(content, "Build.BuildId"),
      attempt: value(content, "SYSTEM_JOBATTEMPT") ?? value(content, "System.JobAttempt"),
      job: value(content, "SYSTEM_JOBDISPLAYNAME") ?? value(content, "System.JobDisplayName"),
      capturedAt: null,
    };
  },
} satisfies RunIdentityProvider);
