import type { RunIdentityProvider } from "../ports.js";

function value(content: string, key: string): string | null {
  return new RegExp(`\\b${key}\\s*[:=]\\s*([^\\s]+)`, "i").exec(content)?.[1] ?? null;
}

export const githubActionsRunIdentityProvider = Object.freeze({
  id: "github-actions-run-identity",
  version: "github-actions-run-identity-v1",
  async parse(input, signal) {
    signal.throwIfAborted();
    const content = input.sources.map(({ content: source }) => source).join("\n");
    if (!/GITHUB_(?:RUN_ID|SHA|REF|REPOSITORY)|github actions/i.test(content)) return null;
    return {
      provider: "github-actions",
      repository: value(content, "GITHUB_REPOSITORY"),
      ref: value(content, "GITHUB_REF"),
      sha: value(content, "GITHUB_SHA"),
      workflow: value(content, "GITHUB_WORKFLOW"),
      runId: value(content, "GITHUB_RUN_ID"),
      attempt: value(content, "GITHUB_RUN_ATTEMPT"),
      job: value(content, "GITHUB_JOB"),
      capturedAt: null,
    };
  },
} satisfies RunIdentityProvider);
