import { safeDisplay } from "@context-overflow/review";
import { omissionPortability } from "./contracts.js";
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
  const cited = new Set(file.schemaVersion === 3
    ? file.evidenceCoverage.parameters.flatMap((parameter) => parameter.supportingEvidenceIds)
    : file.sufficiency.requirements.flatMap((requirement) => requirement.satisfiedBy));
  const quoted = file.evidence.filter((entry) => cited.has(entry.id)).slice(0, MAX_QUOTED_EVIDENCE);
  const scoreSection = file.schemaVersion === 3 ? [
    `## Evidence Coverage v2: ${file.evidenceCoverage.coverage}% (${file.evidenceCoverage.verdict})`,
    "",
    `**Gate: ${file.gate.decision}; enforcement ${file.gate.enforcement}.** ${safeDisplay(file.gate.reasons[0] ?? "")}`,
    "",
    "| Required evidence | Status | Weight | Finding |",
    "| --- | --- | --- | --- |",
    ...file.evidenceCoverage.parameters.map((parameter) =>
      `| ${safeDisplay(parameter.label)} | ${parameter.status} | ${parameter.baseWeight} | ${safeDisplay(parameter.finding)} |`),
  ] : [
    `## Evidence sufficiency: ${file.sufficiency.percent}% (${file.sufficiency.verdict})`,
    "",
    `> ${safeDisplay(file.sufficiency.statement)}`,
    "",
    `**Gate: ${file.gate.decision}.** ${safeDisplay(file.gate.reasons[0] ?? "")}`,
    "",
    "| Required evidence | Status | Weight | Finding |",
    "| --- | --- | --- | --- |",
    ...file.sufficiency.requirements.map((requirement) =>
      `| ${safeDisplay(requirement.label)} | ${requirement.status} | ${requirement.weight} | ${safeDisplay(requirement.finding)} |`),
  ];
  return [
    ...scoreSection,
    "",
    "### Task",
    "",
    file.task.request === null ? "_No separate task request was supplied._" : safeDisplay(file.task.request),
    "",
    `Intent: \`${file.task.intent ?? "unknown"}\` (${file.task.intentStatus}). Readiness: \`${file.readiness.status}\`.`,
    "",
    ...(file.schemaVersion === 2 || file.schemaVersion === 3 ? [
      "### Pipeline assessment",
      "",
      `Classification: \`${file.pipeline.classification.label}\` via \`${file.pipeline.classification.classifierVersion}\`; routing \`${file.pipeline.classification.routing}\` (${file.pipeline.classificationEnvelope.routing.policyVersion}).`,
      `Assessment: \`${file.pipeline.assessment.digest}\` (${file.pipeline.assessment.handle}); projection \`${file.pipeline.projection.kind}\` / \`${file.pipeline.projection.policyVersion}\` / \`${file.pipeline.projection.textHash}\`.`,
      ...(file.schemaVersion === 3 ? [
        `Delivery: \`${file.delivery.status}\`; sidecar \`${file.delivery.sidecarDigest}\`; delivery \`${file.delivery.deliveryDigest}\`.`,
      ] : [
        `Historical Evidence Coverage: ${file.pipeline.evidenceCoverageV2?.status === "available"
          ? `${file.pipeline.evidenceCoverageV2.coverage}% (${file.pipeline.evidenceCoverageV2.verdict})`
          : "unavailable"}.`,
      ]),
      `Protect \`${file.pipeline.protection.status}\`; Verify \`${file.pipeline.verification.status}\` / \`${file.pipeline.verification.decision}\`.`,
      `CQ evaluations: ${file.pipeline.cq.evaluations.map((evaluation) => `${evaluation.detectorId}=${evaluation.outcome}`).join(", ")}.`,
      `CQ findings: ${file.pipeline.cq.findings.length}.`,
      "",
    ] : []),
    "### Sources in this case",
    "",
    "| Source | Type | UTF-8 bytes | Occurrences | Omissions | Content hash |",
    "| --- | --- | --- | --- | --- | --- |",
    ...file.sources.map((source) =>
      `| \`${safeDisplay(source.id)}\` | ${safeDisplay(source.type)} | ${source.utf8Bytes} | ${source.evidenceCount} | ${source.omissionCount} | \`${source.hash}\` |`),
    "",
    ...(file.schemaVersion === 3 || file.sufficiency.namedButAbsent.length === 0 ? [] : [
      "### Named by the failure but not in this case",
      "",
      ...file.sufficiency.namedButAbsent.map((entry) => `- \`${safeDisplay(entry.reference)}\` — ${entry.occurrences} reference(s)`),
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
    omissionMessage(file),
    "",
  ].join("\n");
}

function omissionMessage(file: CaseFile): string {
  const portability = omissionPortability(file);
  if (portability.status === "none") {
    return "No omitted blocks were recorded.";
  }
  if (portability.status === "embedded") {
    return `Embedded omission content: ${portability.embeddedCount}; each embedded block is bound to its retrieval handle.`;
  }
  if (portability.status === "partial") {
    return `Only ${portability.embeddedCount} of ${portability.embeddedCount + portability.handleOnlyCount} omission blocks include portable content; ${portability.handleOnlyCount} are handle-only and unavailable offline.`;
  }
  return `Omission content is handle-only (${portability.handleOnlyCount} block(s)); a handle alone is not proof that the original bytes traveled with this export.`;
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
    `Pipeline metadata changed: ${diff.pipelineChanged ? "yes" : "no"}.`,
    "",
  ].join("\n");
}
