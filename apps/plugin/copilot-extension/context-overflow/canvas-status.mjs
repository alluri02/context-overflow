// The canvas host renders this string beside the panel title, and the same text labels the
// clickable review link in the conversation. Leading with the evidence sufficiency score
// makes the headline verdict readable before the panel is opened, while the panel itself
// carries the requirement-by-requirement detail behind that number.
//
// `apps/plugin/src/sufficiency-label.ts` is the twin of this function for the built runtime.
// This copy is dependency-free because the canvas provider is loaded before that build is
// resolvable; `tests/canvas-status.test.ts` asserts the two agree on every input.
//
// A score is only shown when the receipt actually produced one. Reporting a placeholder
// percentage would be worse than reporting none, because the whole point of the score is
// that it is derived from the evidence rather than guessed.
export function sufficiencyStatus(percent, detail, fallback, scoreKind = "evidence-coverage-v2") {
    if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) return fallback;
    const score = Math.round(percent * 100) / 100;
    const label = scoreKind === "legacy-sufficiency-v1"
        ? "Sufficiency"
        : "Evidence Coverage score";
    return typeof detail === "string" && detail.length > 0
        ? `${label} ${score}% · ${detail}`
        : `${label} ${score}%`;
}
