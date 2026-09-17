// The canvas host renders this string beside the panel title. Leading with the evidence
// sufficiency score makes the headline verdict readable before the panel is opened, while
// the panel itself carries the requirement-by-requirement detail behind that number.
//
// A score is only shown when the receipt actually produced one. Reporting a placeholder
// percentage would be worse than reporting none, because the whole point of the score is
// that it is derived from the evidence rather than guessed.
export function sufficiencyStatus(percent, detail, fallback) {
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) return fallback;
    return typeof detail === "string" && detail.length > 0
        ? `Sufficiency ${percent}% · ${detail}`
        : `Sufficiency ${percent}%`;
}
