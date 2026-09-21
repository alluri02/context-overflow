// Canonical rendering of the evidence sufficiency score wherever it is shown outside the
// review panel: the canvas host chrome, and the clickable link the agent puts in the
// conversation. One formatter means the number beside the panel title, the number in the
// chat link and the number inside the panel body cannot drift apart.
//
// `apps/plugin/copilot-extension/context-overflow/canvas-status.mjs` carries a
// dependency-free copy, because the canvas provider is loaded before the built runtime is
// resolvable. `tests/canvas-status.test.ts` asserts the two agree on every input.
//
// A score is only rendered when the receipt actually produced one. A placeholder
// percentage would be worse than none, because the point of the score is that it is
// derived from the evidence rather than guessed.
export function sufficiencyLabel(
  percent: unknown,
  detail: unknown,
  fallback: string,
  scoreKind: "evidence-coverage-v2" | "legacy-sufficiency-v1" = "evidence-coverage-v2",
): string {
  if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) return fallback;
  const score = Math.round(percent * 100) / 100;
  const label = scoreKind === "legacy-sufficiency-v1"
    ? "Sufficiency"
    : "Evidence Coverage score";
  return typeof detail === "string" && detail.length > 0
    ? `${label} ${score}% · ${detail}`
    : `${label} ${score}%`;
}
