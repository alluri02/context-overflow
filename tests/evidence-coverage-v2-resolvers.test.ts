import assert from "node:assert/strict";
import test from "node:test";
import {
  azurePipelinesRunIdentityProvider,
  genericRunIdentityProvider,
  githubActionsRunIdentityProvider,
  jenkinsRunIdentityProvider,
} from "@context-overflow/review";

const signal = new AbortController().signal;
const input = (environment: Record<string, string>, revision: string | null = null) => ({
  comparisons: [{
    status: "equal" as const,
    captured: { sourceId: "log", hash: `sha256:${"a".repeat(64)}` },
    current: { sourceId: "log", hash: `sha256:${"a".repeat(64)}` },
    capturedFacts: { revision, environment },
    currentFacts: { revision, environment },
  }],
});

test("run identity providers consume normalized authorized facts", async () => {
  assert.equal((await githubActionsRunIdentityProvider.parse(input(
    { GITHUB_RUN_ID: "42", GITHUB_SHA: "abcdef1234567", GITHUB_REF: "refs/heads/main", GITHUB_REPOSITORY: "owner/repo", GITHUB_JOB: "test" },
  ), signal))?.runId, "42");
  assert.equal((await azurePipelinesRunIdentityProvider.parse(input(
    { BUILD_BUILDID: "43", BUILD_SOURCEVERSION: "abcdef1234567", BUILD_SOURCEBRANCH: "refs/heads/main" },
  ), signal))?.runId, "43");
  assert.equal((await jenkinsRunIdentityProvider.parse(input(
    { provider: "jenkins", BUILD_NUMBER: "44", GIT_COMMIT: "abcdef1234567" },
  ), signal))?.runId, "44");
  assert.equal((await genericRunIdentityProvider.parse(input(
    { run_id: "804", job: "build", workflow: "compile" },
  ), signal))?.runId, "804");
});

test("run identity providers ignore unverified raw-looking input", async () => {
  const rawLooking = {
    comparisons: [],
    request: "CI run 804",
    sources: [{ content: "GITHUB_RUN_ID=42 failure:1" }],
  };
  assert.equal(await githubActionsRunIdentityProvider.parse(rawLooking, signal), null);
  assert.equal(await genericRunIdentityProvider.parse(
    rawLooking,
    signal,
  ), null);
});

test("generic identity uses a unique authorized revision without interpreting logs", async () => {
  const identity = await genericRunIdentityProvider.parse(input({}, "abcdef1234567"), signal);
  assert.equal(identity?.sha, "abcdef1234567");
  assert.equal(identity?.runId, null);
});
