import assert from "node:assert/strict";
import test from "node:test";
import {
  azurePipelinesRunIdentityProvider,
  genericRunIdentityProvider,
  githubActionsRunIdentityProvider,
  jenkinsRunIdentityProvider,
} from "@context-overflow/review";

const signal = new AbortController().signal;
const input = (content: string) => ({
  request: "Diagnose the failure.",
  sources: [{ sourceId: "log", name: "build.log", content }],
});

test("run identity providers parse explicit provider identities", async () => {
  assert.equal((await githubActionsRunIdentityProvider.parse(input(
    "GITHUB_RUN_ID=42 GITHUB_SHA=abcdef1234567 GITHUB_REF=refs/heads/main GITHUB_REPOSITORY=owner/repo GITHUB_JOB=test",
  ), signal))?.runId, "42");
  assert.equal((await azurePipelinesRunIdentityProvider.parse(input(
    "BUILD_BUILDID=43 BUILD_SOURCEVERSION=abcdef1234567 BUILD_SOURCEBRANCH=refs/heads/main",
  ), signal))?.runId, "43");
  assert.equal((await jenkinsRunIdentityProvider.parse(input(
    "JENKINS_URL=https://jenkins.example BUILD_NUMBER=44 GIT_COMMIT=abcdef1234567",
  ), signal))?.runId, "44");
  assert.equal((await genericRunIdentityProvider.parse(input(
    "CI run 804, job build, step compile",
  ), signal))?.runId, "804");
});

test("generic run identity never fabricates a run ID from a failure ID", async () => {
  assert.equal(await genericRunIdentityProvider.parse(
    input("failure:1\nError: synthetic"),
    signal,
  ), null);
});
