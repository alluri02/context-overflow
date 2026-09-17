import type { RunIdentityProvider } from "../ports.js";

function value(content: string, key: string): string | null {
  return new RegExp(`\\b${key}\\s*[:=]\\s*([^\\s]+)`, "i").exec(content)?.[1] ?? null;
}

export const jenkinsRunIdentityProvider = Object.freeze({
  id: "jenkins-run-identity",
  version: "jenkins-run-identity-v1",
  async parse(input, signal) {
    signal.throwIfAborted();
    const content = input.sources.map(({ content: source }) => source).join("\n");
    if (!/BUILD_NUMBER|JENKINS_URL|jenkins/i.test(content)) return null;
    return {
      provider: "jenkins",
      repository: value(content, "GIT_URL"),
      ref: value(content, "GIT_BRANCH"),
      sha: value(content, "GIT_COMMIT"),
      workflow: value(content, "JOB_NAME"),
      runId: value(content, "BUILD_NUMBER"),
      attempt: null,
      job: value(content, "JOB_NAME"),
      capturedAt: value(content, "BUILD_ID"),
    };
  },
} satisfies RunIdentityProvider);
