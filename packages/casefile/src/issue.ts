import { safeDisplay } from "@context-overflow/review";
import type { CaseFile } from "./contracts.js";
import type { CaseFileDiff } from "./verify.js";

const MAX_QUOTED_EVIDENCE = 12;
const MAX_QUOTED_UTF16 = 400;

function quote(text: string): string {
  const display = safeDisplay(text);
  return display.length <= MAX_QUOTED_UTF16 ? display : `${display.slice(0, MAX_QUOTED_UTF16)}\n… (${display.length - MAX_QUOTED_UTF16} more units; retrieve the exact bytes by occurrence ID)`;
}

// A bug arrives with a verified repro case instead of a log dump.
export function renderIssueBody(file: CaseFile, options: { readonly attachmentName?: string } = {}): string {
  const sufficiency = file.sufficiency;
  const cited = new Set(sufficiency.requirements.flatMap((requirement) => requirement.satisfiedBy));
  const quoted = file.evidence.filter((entry) => cited.has(entry.id)).slice(0, MAX_QUOTED_EVIDENCE);
  return [
    `## Evidence sufficiency: ${sufficiency.percent}% (${sufficiency.verdict})`,
    "",
    `> ${safeDisplay(sufficiency.statement)}`,
    "",
    `Shadow v2: raw ${file.sufficiencyV2.raw.composite.percent}% -> prepared ${file.sufficiencyV2.prepared?.composite.percent ?? "unavailable"} (${file.sufficiencyV2.prepared?.effectiveVerdict ?? "unavailable"}); v1 remains enforcement authority.`,
    "",
    `**Gate: ${file.gate.decision}.** ${safeDisplay(file.gate.reasons[0] ?? "")}`,
    "",
    "| Required evidence | Status | Weight | Finding |",
    "| --- | --- | --- | --- |",
    ...sufficiency.requirements.map((requirement) =>
      `| ${safeDisplay(requirement.label)} | ${requirement.status} | ${requirement.weight} | ${safeDisplay(requirement.finding)} |`),
    "",
    "### Task",
    "",
    file.task.request === null ? "_No separate task request was supplied._" : safeDisplay(file.task.request),
    "",
    `Intent: \`${file.task.intent ?? "unknown"}\` (${file.task.intentStatus}). Readiness: \`${file.readiness.status}\`.`,
    "",
    "### Sources in this case",
    "",
    "| Source | Type | UTF-8 bytes | Occurrences | Omissions | Content hash |",
    "| --- | --- | --- | --- | --- | --- |",
    ...file.sources.map((source) =>
      `| \`${safeDisplay(source.id)}\` | ${safeDisplay(source.type)} | ${source.utf8Bytes} | ${source.evidenceCount} | ${source.omissionCount} | \`${source.hash}\` |`),
    "",
    ...(sufficiency.namedButAbsent.length === 0 ? [] : [
      "### Named by the failure but not in this case",
      "",
      ...sufficiency.namedButAbsent.map((entry) => `- \`${safeDisplay(entry.reference)}\` — ${entry.occurrences} reference(s)`),
      "",
      "Attach these and re-export the case file to raise sufficiency.",
      "",
    ]),
    `### Cited evidence (${quoted.length} of ${file.evidence.length} occurrences)`,
    "",
    ...quoted.flatMap((entry) => [
      `<details><summary><code>${entry.id}</code> · ${entry.category} · <code>${entry.hash}</code></summary>`,
      "",
      "```text",
      quote(entry.content),
      "```",
      "",
      "</details>",
      "",
    ]),
    "### Verify this case",
    "",
    "```",
    `context-overflow casefile verify ${options.attachmentName ?? "case.json"}`,
    `context-overflow casefile replay ${options.attachmentName ?? "case.json"}`,
    "```",
    "",
    "| Identity | Digest |",
    "| --- | --- |",
    `| Case handle | \`${file.binding.caseHandle}\` |`,
    `| Package digest | \`${file.binding.packageDigest}\` |`,
    `| Prepared payload digest | \`${file.binding.payloadDigest}\` |`,
    `| Replay prompt digest | \`${file.replayPromptHash}\` |`,
    `| Evidence digest | \`${file.evidenceDigest}\` |`,
    `| Case file body digest | \`${file.bodyDigest}\` |`,
    "",
    `Produced by ${file.producer.name} ${file.producer.version} (${file.method}) at ${file.producedAt}.`,
    "Every omitted block stays retrievable by handle; nothing in this case was discarded.",
    "",
  ].join("\n");
}

export function renderDiff(diff: CaseFileDiff): string {
  return [
    `Case file diff: ${diff.from.percent}% (${diff.from.verdict}) -> ${diff.to.percent}% (${diff.to.verdict}); delta ${diff.sufficiencyDelta >= 0 ? "+" : ""}${diff.sufficiencyDelta}.`,
    `From case ${diff.from.caseHandle} produced at ${diff.from.producedAt}.`,
    `To   case ${diff.to.caseHandle} produced at ${diff.to.producedAt}.`,
    `Requirements resolved: ${diff.resolvedRequirements.join(", ") || "none"}.`,
    `Requirements regressed: ${diff.regressedRequirements.join(", ") || "none"}.`,
    `Sources added: ${diff.addedSources.join(", ") || "none"}; removed: ${diff.removedSources.join(", ") || "none"}.`,
    `Evidence occurrences added: ${diff.addedEvidence}; removed: ${diff.removedEvidence}.`,
    `Named files now supplied: ${diff.suppliedNamedFiles.join(", ") || "none"}.`,
    `Still named but absent: ${diff.stillNamedButAbsent.join(", ") || "none"}.`,
    `Gate decision changed: ${diff.gateChanged ? "yes" : "no"}.`,
    `Evidence content changed: ${diff.evidenceChanged ? "yes" : "no"}.`,
    "",
  ].join("\n");
}
