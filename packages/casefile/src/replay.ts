import { hashText } from "@context-overflow/core";
import { CaseFileBodySchema, omissionPortability } from "./contracts.js";
import type {
  CaseFileBody,
  LegacyCaseFileBody,
  PipelineCaseFileBody,
  PipelineCaseFileBodyV3,
} from "./contracts.js";

const RULES = [
  "Answer only from the evidence recorded below. Do not infer an unobserved cause.",
  "Cite the exact evidence ID for every causal claim.",
  "If the recorded evidence cannot identify the cause, say so and name exactly what is missing.",
  "Every occurrence below is exact original UTF-8, addressed by source, byte range and SHA-256.",
];

// The case file carries every occurrence. The replay rendering quotes the decisive ones and
// summarizes the rest by identity, so a later reader gets a promptable artifact, not a second dump.
export const REPLAY_QUOTED_OCCURRENCES = 120;
export const REPLAY_PRIORITY_FLOOR = 70;
export const REPLAY_ENUMERATED_OCCURRENCES = 60;

export type ReplayInput =
  | Omit<LegacyCaseFileBody, "replayPromptHash">
  | Omit<PipelineCaseFileBody, "replayPromptHash">
  | Omit<PipelineCaseFileBodyV3, "replayPromptHash">;
function decisive(evidence: ReplayInput["evidence"]): { quoted: ReplayInput["evidence"]; listed: ReplayInput["evidence"] } {
  const ordered = evidence.map((entry, order) => ({ entry, order }))
    .sort((left, right) => right.entry.priority - left.entry.priority || left.order - right.order);
  const above = ordered.filter((item) => item.entry.priority >= REPLAY_PRIORITY_FLOOR);
  const selected = (above.length === 0 ? ordered : above).slice(0, REPLAY_QUOTED_OCCURRENCES);
  const chosen = new Set(selected.map((item) => item.order));
  return {
    quoted: evidence.filter((_entry, order) => chosen.has(order)),
    listed: evidence.filter((_entry, order) => !chosen.has(order)),
  };
}

function summarizeListed(listed: ReplayInput["evidence"]): string[] {
  if (listed.length <= REPLAY_ENUMERATED_OCCURRENCES) {
    return listed.map((entry) => `- ${entry.id} · ${entry.hash} · priority ${entry.priority}`);
  }
  const groups = new Map<string, { count: number; highest: number }>();
  for (const entry of listed) {
    const group = groups.get(entry.category);
    if (group === undefined) {
      groups.set(entry.category, { count: 1, highest: entry.priority });
    } else {
      group.count += 1;
      group.highest = Math.max(group.highest, entry.priority);
    }
  }
  return [...groups.entries()]
    .sort((left, right) => right[1].highest - left[1].highest || left[0].localeCompare(right[0]))
    .map(([category, group]) => `- ${group.count} ${category} occurrence(s), highest priority ${group.highest}`);
}

// The portable artifact: what any agent, any model, can run later without the original files.
export function replayPrompt(input: ReplayInput): string {
  const { quoted, listed } = decisive(input.evidence);
  const scoreLines = input.schemaVersion === 3 ? [
    `## Evidence Coverage v2: ${input.evidenceCoverage.coverage}% (${input.evidenceCoverage.verdict})`,
    `Gate: ${input.gate.decision}; enforcement ${input.gate.enforcement}; exit ${input.gate.exitCode}.`,
    ...input.evidenceCoverage.parameters.map((parameter) =>
      `- ${parameter.status === "satisfied" ? "[x]" : parameter.status === "partial" ? "[~]" : "[ ]"} ${parameter.label} (${parameter.baseWeight} pts): ${parameter.finding}`),
  ] : [
    `## Evidence sufficiency: ${input.sufficiency.percent}% (${input.sufficiency.verdict})`,
    input.sufficiency.statement,
    "",
    ...input.sufficiency.requirements.map((requirement) =>
      `- ${requirement.status === "present" ? "[x]" : requirement.status === "partial" ? "[~]" : "[ ]"} ${requirement.label} (${requirement.weight} pts): ${requirement.finding}`),
  ];
  const lines: string[] = [
    `# Context Overflow case file ${input.binding.caseHandle}`,
    `Produced by ${input.producer.name} ${input.producer.version} using ${input.method}.`,
    "",
    ...scoreLines,
    "",
    "## Task",
    input.task.request ?? "(no separate task request was supplied)",
    `Intent: ${input.task.intent ?? "unknown"} (${input.task.intentStatus}).`,
    `Readiness: ${input.readiness.status}.`,
    "",
    "## Rules",
    ...RULES.map((rule) => `- ${rule}`),
    "",
    `## Sources (${input.sources.length})`,
    ...input.sources.map((source) =>
      `- ${source.id}: ${source.type}, ${source.utf8Bytes} UTF-8 bytes, ${source.hash}, ${source.evidenceCount} occurrence(s), ${source.omissionCount} omission(s).`),
    "",
    `## Evidence (${quoted.length} of ${input.evidence.length} exact occurrences, at or above decisive priority ${REPLAY_PRIORITY_FLOOR})`,
  ];
  for (const entry of quoted) {
    lines.push(
      `### ${entry.id}`,
      `${entry.category} · ${entry.sourceId} utf8 ${entry.range.utf8.start}:${entry.range.utf8.end} · ${entry.hash} · priority ${entry.priority} · ${entry.visible ? "visible in payload" : "stored only"}`,
      "```",
      entry.content,
      "```",
    );
  }
  if (listed.length > 0) {
    lines.push("",
      `## Further occurrences carried by this case file but not quoted here (${listed.length})`,
      "These are lower-priority supporting occurrences. Retrieve any of them by ID; none were discarded.",
      ...summarizeListed(listed));
  }
  if ("pipeline" in input) {
    const pipeline = input.pipeline;
    const binary = pipeline.classificationEnvelope.binary;
    lines.push("",
      "## Pipeline assessment",
      `Assessment ${pipeline.assessment.handle} · ${pipeline.assessment.digest} · schema v${pipeline.assessment.schemaVersion}.`,
      `Classification: ${binary.label} · ${binary.classifierVersion} · ${pipeline.classificationEnvelope.routing.kind} (${pipeline.classificationEnvelope.routing.policyVersion}) · confidence ${binary.confidence} · ${binary.ambiguous ? "ambiguous" : "unambiguous"}.`,
      `Classification reason: ${binary.reason}`,
      `Projection: ${pipeline.projection.kind} · ${pipeline.projection.policyVersion} · ${pipeline.projection.textHash}.`,
      `Protect: ${pipeline.protection.implementation} (${pipeline.protection.status}).`,
      `Verify: ${pipeline.verification.implementation} (${pipeline.verification.status}, ${pipeline.verification.decision}).`,
      `CQ evaluations: ${pipeline.cq.evaluations.map((evaluation) => `${evaluation.detectorId}=${evaluation.outcome}`).join(", ")}.`,
      `CQ findings: ${pipeline.cq.findings.map((finding) => `${finding.findingId}=${finding.category}`).join(", ") || "none"}.`);
  }
  if (input.schemaVersion !== 3 && input.sufficiency.namedButAbsent.length > 0) {
    lines.push("",
      "## Named in this evidence but absent from this case",
      ...input.sufficiency.namedButAbsent.map((entry) => `- ${entry.reference} (${entry.occurrences} reference(s), cited by ${entry.citedBy.join(", ")})`),
      "Do not assume the contents of these files. Request them or state that the case is insufficient without them.");
  }
  if (input.omissions.length > 0) {
    if (input.schemaVersion === 1) {
      lines.push("",
        `## Omitted blocks (${input.omissions.length}, retrievable by handle, never discarded)`,
        ...input.omissions.map((omission) =>
          `- ${omission.transformationId} ${omission.operation} · ${omission.sourceId} utf8 ${omission.range.utf8.start}:${omission.range.utf8.end} · ${omission.retrievalHandle}`));
    } else {
      const portability = omissionPortability(input);
      lines.push("",
        `## Omitted blocks (${input.omissions.length}, ${portability.status})`,
        portability.status === "handle-only"
          ? "The original omission bytes are not embedded in this portable prompt. A retrieval handle alone is not proof that those bytes traveled with the export."
          : portability.status === "partial"
            ? "Only some omission bytes are embedded in this portable prompt; handle-only entries remain unavailable offline."
            : portability.status === "embedded"
              ? "The omission bytes below are embedded and independently bound to their retrieval handles."
              : "No omission blocks were recorded.",
        ...input.omissions.flatMap((omission) => {
          const content = "content" in omission ? omission.content : null;
          return [
            `- ${omission.transformationId} ${omission.operation} · ${omission.sourceId} utf8 ${omission.range.utf8.start}:${omission.range.utf8.end} · ${omission.retrievalHandle}${content === null ? " · handle-only" : " · embedded"}`,
            ...(content === null ? [] : ["```", content, "```"]),
          ];
        }));
    }
  }
  if (input.warnings.length > 0) {
    lines.push("", `## Warnings (${input.warnings.length})`,
      ...input.warnings.map((warning) => `- ${warning.severity}: ${warning.code} — ${warning.message}`));
  }
  lines.push("",
    "## Integrity",
    `Case handle: ${input.binding.caseHandle}`,
    `Anchor case handle: ${input.binding.anchorCaseHandle}`,
    `Package digest: ${input.binding.packageDigest}`,
    `Prepared payload digest: ${input.binding.payloadDigest}`,
    `Prepared payload: ${input.preparedTextUtf8Bytes} UTF-8 bytes, ${input.preparedTextHash}`,
    `Evidence digest (stable across review generations): ${input.evidenceDigest}`,
    `Generation ${input.binding.generation}, revision ${input.binding.revision}.`,
    "");
  return lines.join("\n");
}

export function withReplayPrompt(input: ReplayInput): CaseFileBody {
  return CaseFileBodySchema.parse({ ...input, replayPromptHash: hashText(replayPrompt(input)) });
}