import type { RunIdentity, RunIdentityInput, RunIdentityProvider } from "../ports.js";
import { azurePipelinesRunIdentityProvider } from "./azure-pipelines.js";
import { genericRunIdentityProvider } from "./generic.js";
import { githubActionsRunIdentityProvider } from "./github-actions.js";
import { jenkinsRunIdentityProvider } from "./jenkins.js";

export const BUILT_IN_RUN_IDENTITY_PROVIDERS: readonly RunIdentityProvider[] = Object.freeze([
  githubActionsRunIdentityProvider,
  azurePipelinesRunIdentityProvider,
  jenkinsRunIdentityProvider,
  genericRunIdentityProvider,
]);

function specificity(identity: RunIdentity): number {
  return Object.values(identity).filter((value) => value !== null).length;
}

export async function resolveRunIdentity(
  input: RunIdentityInput,
  providers: readonly RunIdentityProvider[],
  signal: AbortSignal,
): Promise<RunIdentity | null> {
  const identities = (await Promise.all(providers.map((provider) =>
    provider.parse(input, signal)))).filter((identity): identity is RunIdentity =>
    identity !== null);
  return identities.sort((left, right) => specificity(right) - specificity(left))[0] ?? null;
}

export {
  azurePipelinesRunIdentityProvider,
  genericRunIdentityProvider,
  githubActionsRunIdentityProvider,
  jenkinsRunIdentityProvider,
};
