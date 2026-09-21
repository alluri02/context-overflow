import type { RunIdentityInput } from "../ports.js";

function captured(input: RunIdentityInput) {
  return input.comparisons.flatMap((comparison) =>
    comparison.status === "equal" || comparison.status === "mismatch"
      ? [comparison.capturedFacts] : []);
}

export function environmentValue(
  input: RunIdentityInput,
  aliases: readonly string[],
): string | null {
  const names = new Set(aliases.map((alias) => alias.toLowerCase()));
  const values = captured(input).flatMap(({ environment }) =>
    environment === null
      ? []
      : Object.entries(environment).flatMap(([key, value]) =>
          names.has(key.toLowerCase()) && value.length > 0 ? [value] : []));
  const unique = [...new Set(values)];
  return unique.length === 1 ? unique[0]! : null;
}

export function capturedRevision(input: RunIdentityInput): string | null {
  const revisions = [...new Set(captured(input)
    .flatMap(({ revision }) => revision === null ? [] : [revision]))];
  return revisions.length === 1 ? revisions[0]! : null;
}
