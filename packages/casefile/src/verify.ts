import { z } from "zod";
import { hashText } from "@context-overflow/core";
import {
  CASEFILE_LIMITS, CaseFileError, CaseFileSchema, digestBody, digestEvidence, omissionPortability,
} from "./contracts.js";
import type { CaseFile } from "./contracts.js";
import { replayPrompt } from "./replay.js";

export interface VerifiedCaseFile {
  readonly file: CaseFile;
  readonly checks: readonly { readonly name: string; readonly passed: true }[];
}

const CHECKS = [
  "schema",
  "body-digest",
  "evidence-hashes",
  "evidence-identity",
  "source-membership",
  "omission-membership",
  "sufficiency-arithmetic",
  "sufficiency-derivation",
  "gate-consistency",
  "evidence-digest",
  "replay-digest",
] as const;
const PIPELINE_CHECKS = ["pipeline-binding", "portable-omissions"] as const;
const V3_CHECKS = ["evidence-coverage", "delivery-binding"] as const;

function fail(code: CaseFileError["code"], check: string, detail: string): never {
  throw new CaseFileError(code, `Case file check "${check}" failed: ${detail} The case file is rejected; no partial content is returned.`);
}

export function parseCaseFile(input: unknown): CaseFile {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    const version = (input as { readonly schemaVersion?: unknown }).schemaVersion;
    if (typeof version === "number" && version !== 1 && version !== 2 && version !== 3) {
      throw new CaseFileError("unsupported-version", `unsupported-version: context-overflow case-file schema version ${version} is not supported.`);
    }
  }
  const parsed = CaseFileSchema.safeParse(input);
  if (!parsed.success) {
    throw new CaseFileError("invalid-case-file", `This is not a valid context-overflow case file: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ")}`);
  }
  return parsed.data;
}

export function readCaseFile(bytes: Uint8Array): CaseFile {
  if (bytes.byteLength > CASEFILE_LIMITS.maxBytes) {
    throw new CaseFileError("size-limit", "The supplied case file exceeds 16 MiB and is not parsed.");
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch (error) {
    throw new CaseFileError("unreadable", "The supplied case file is not valid UTF-8 JSON.", { cause: error });
  }
  return parseCaseFile(value);
}

// Fail closed: any mismatch rejects the whole bundle rather than returning a partial case.
export function verifyCaseFile(input: unknown): VerifiedCaseFile {
  const file = parseCaseFile(input);
  const { bodyDigest, ...body } = file;
  if (digestBody(body) !== bodyDigest) {
    fail("digest-mismatch", "body-digest", "The recorded body digest does not match the exact canonical bundle contents.");
  }
  const sourceIds = new Set(file.sources.map((source) => source.id));
  const seen = new Set<string>();
  for (const entry of file.evidence) {
    if (hashText(entry.content) !== entry.hash) {
      fail("evidence-mismatch", "evidence-hashes", `Occurrence ${entry.id} does not hash to its recorded content.`);
    }
    if (entry.id !== `evidence:${entry.sourceId}:${entry.range.utf16.start}:${entry.range.utf16.end}:${entry.category}`) {
      fail("evidence-mismatch", "evidence-identity", `Occurrence ${entry.id} does not identify its own source, range and category.`);
    }
    if (entry.range.utf16.end - entry.range.utf16.start !== entry.content.length
      || entry.range.utf8.end - entry.range.utf8.start !== Buffer.byteLength(entry.content, "utf8")) {
      fail("evidence-mismatch", "evidence-identity", `Occurrence ${entry.id} has a range that does not match its recorded bytes.`);
    }
    if (seen.has(entry.id)) {
      fail("evidence-mismatch", "evidence-identity", `Occurrence ${entry.id} appears twice; distinct occurrences must keep distinct provenance.`);
    }
    seen.add(entry.id);
    if (!sourceIds.has(entry.sourceId)) {
      fail("evidence-mismatch", "source-membership", `Occurrence ${entry.id} references a source that this case file does not carry.`);
    }
  }
  for (const source of file.sources) {
    const count = file.evidence.filter((entry) => entry.sourceId === source.id).length;
    if (count !== source.evidenceCount) {
      fail("evidence-mismatch", "source-membership", `Source ${source.id} claims ${source.evidenceCount} occurrences but carries ${count}.`);
    }
    if (source.handle !== `blob:${source.hash}`) {
      fail("evidence-mismatch", "source-membership", `Source ${source.id} has a handle that does not identify its content hash.`);
    }
  }
  const transformationIds = new Set<string>();
  for (const omission of file.omissions) {
    if (!sourceIds.has(omission.sourceId)) {
      fail("evidence-mismatch", "omission-membership", `Omission ${omission.transformationId} references an absent source.`);
    }
    if (transformationIds.has(omission.transformationId)) {
      fail("evidence-mismatch", "omission-membership", `Omission ${omission.transformationId} appears twice.`);
    }
    transformationIds.add(omission.transformationId);
    if (omission.range.utf8.end - omission.range.utf8.start !== omission.utf8Bytes) {
      fail("evidence-mismatch", "omission-membership", `Omission ${omission.transformationId} has a range that contradicts its recorded byte length.`);
    }
  }
  if (file.schemaVersion !== 3) {
    const credit = file.sufficiency.requirements.reduce((sum, requirement) => sum + requirement.credit, 0);
    if (Math.round(credit) !== file.sufficiency.percent) {
      fail("evidence-mismatch", "sufficiency-arithmetic", "The recorded score is not the exact sum of its requirement credit.");
    }
    for (const requirement of file.sufficiency.requirements) {
      if (requirement.satisfiedBy.some((id) => !seen.has(id))) {
        fail("evidence-mismatch", "sufficiency-derivation", `Requirement ${requirement.id} cites an occurrence that this case file does not carry.`);
      }
    }
    if (file.gate.statement !== file.sufficiency.statement
      || JSON.stringify(file.gate.sufficiency) !== JSON.stringify(file.sufficiency)) {
      fail("evidence-mismatch", "gate-consistency", "The recorded gate does not carry the same sufficiency report shown beside it.");
    }
    if (file.gate.inputs.evidenceCount !== file.evidence.length
      || file.gate.inputs.sourceCount !== file.sources.length) {
      fail("evidence-mismatch", "gate-consistency", "The recorded gate inputs contradict the bundled sources or evidence.");
    }
  } else {
    if (file.gate.reportDigest !== file.evidenceCoverage.reportDigest) {
      fail("evidence-mismatch", "evidence-coverage", "The v2 gate does not bind the recorded Evidence Coverage report.");
    }
    const cited = new Set(file.evidenceCoverage.parameters.flatMap(
      ({ supportingEvidenceIds }) => supportingEvidenceIds,
    ));
    const unknown = [...cited].find((id) => !seen.has(id));
    if (unknown !== undefined) {
      fail("evidence-mismatch", "evidence-coverage", `Evidence Coverage cites missing occurrence ${unknown}.`);
    }
    if (!("schemaVersion" in file.binding) || file.binding.schemaVersion !== 3
      || file.delivery.sidecarDigest !== file.binding.pipeline.evidenceCoverage.digest
      || file.delivery.deliveryDigest !== file.binding.pipeline.evidenceCoverage.deliveryDigest) {
      fail("evidence-mismatch", "delivery-binding", "The case-file delivery identity does not match the v3 review binding.");
    }
  }
  if (digestEvidence(file) !== file.evidenceDigest) {
    fail("digest-mismatch", "evidence-digest", "The recorded evidence digest does not match the exact bundled sources, occurrences and score.");
  }
  if (file.schemaVersion === 2 || file.schemaVersion === 3) {
    const binary = file.pipeline.classificationEnvelope.binary;
    if (file.pipeline.classification.label !== binary.label
      || file.pipeline.classification.classifierVersion !== binary.classifierVersion
      || file.pipeline.classification.confidence !== binary.confidence
      || file.pipeline.classification.ambiguous !== binary.ambiguous
      || file.pipeline.classification.reason !== binary.reason
      || file.pipeline.classification.routing !== file.pipeline.classificationEnvelope.routing.kind) {
      fail("evidence-mismatch", "pipeline-binding", "The compact binary classification does not match the bound classification envelope.");
    }
    if (file.pipeline.projectionIdentity.digest !== file.pipeline.projection.textHash
      || file.pipeline.projectionIdentity.kind !== file.pipeline.projection.kind
      || file.pipeline.projectionIdentity.policyVersion !== file.pipeline.projection.policyVersion) {
      fail("evidence-mismatch", "pipeline-binding", "The recorded projection identity does not match the exact displayed projection.");
    }
    const portability = omissionPortability(file);
    if (file.portable.omissions.embeddedCount !== portability.embeddedCount
      || file.portable.omissions.handleOnlyCount !== portability.handleOnlyCount) {
      fail("evidence-mismatch", "portable-omissions", "The portable omission counters do not match the omission content carried by this case file.");
    }
  }
  const { replayPromptHash: _hash, ...replayInput } = body;
  if (hashText(replayPrompt(replayInput)) !== file.replayPromptHash) {
    fail("digest-mismatch", "replay-digest", "The replay prompt this case file produces does not match its recorded digest.");
  }
  const checkNames = file.schemaVersion === 3
    ? [...CHECKS.filter((name) =>
      name !== "sufficiency-arithmetic" && name !== "sufficiency-derivation"),
    ...PIPELINE_CHECKS, ...V3_CHECKS]
    : file.schemaVersion === 2 ? [...CHECKS, ...PIPELINE_CHECKS] : CHECKS;
  return { file, checks: checkNames.map((name) => ({ name, passed: true })) };
}

// Categories travel inside the bundle, so a later reader can independently recheck the
// requirements that depend only on them. Causal-chain and implicated-source additionally
// depend on the full source text, which a case file deliberately does not carry.
export function recheckEvidenceClasses(file: CaseFile): readonly { readonly id: string; readonly recorded: string; readonly recomputed: string; readonly agrees: boolean }[] {
  if (file.schemaVersion === 3) return [];
  const count = (...categories: string[]): number => file.evidence.filter((entry) => categories.includes(entry.category)).length;
  const expected: Record<string, string> = {
    "failure-signal": count("error-message", "failing-test") > 0 ? "present" : "absent",
    "failure-type": count("exception-type") > 0 ? "present" : "absent",
    reproduction: count("command") > 0 ? "present" : "absent",
  };
  return file.sufficiency.requirements
    .filter((requirement) => expected[requirement.id] !== undefined)
    .map((requirement) => ({
      id: requirement.id,
      recorded: requirement.status,
      recomputed: expected[requirement.id] ?? "unknown",
      agrees: requirement.status === expected[requirement.id],
    }));
}

export const CaseFileDiffSchema = z.strictObject({
  from: z.strictObject({ caseHandle: z.string(), percent: z.number(), verdict: z.string(), producedAt: z.string() }),
  to: z.strictObject({ caseHandle: z.string(), percent: z.number(), verdict: z.string(), producedAt: z.string() }),
  sufficiencyDelta: z.number(),
  resolvedRequirements: z.array(z.string()),
  regressedRequirements: z.array(z.string()),
  addedSources: z.array(z.string()),
  removedSources: z.array(z.string()),
  addedEvidence: z.number().int(),
  removedEvidence: z.number().int(),
  suppliedNamedFiles: z.array(z.string()),
  stillNamedButAbsent: z.array(z.string()),
  gateChanged: z.boolean(),
  evidenceChanged: z.boolean(),
  pipelineChanged: z.boolean().default(false),
});

export type CaseFileDiff = z.infer<typeof CaseFileDiffSchema>;

export function diffCaseFiles(from: CaseFile, to: CaseFile): CaseFileDiff {
  if (from.schemaVersion === 3 || to.schemaVersion === 3) {
    const fromCoverage = from.schemaVersion === 3
      ? from.evidenceCoverage
      : { coverage: from.sufficiency.percent, verdict: from.sufficiency.verdict, parameters: [] };
    const toCoverage = to.schemaVersion === 3
      ? to.evidenceCoverage
      : { coverage: to.sufficiency.percent, verdict: to.sufficiency.verdict, parameters: [] };
    const fromPercent = fromCoverage.coverage ?? 0;
    const toPercent = toCoverage.coverage ?? 0;
    const fromSources = new Set(from.sources.map((source) => source.id));
    const toSources = new Set(to.sources.map((source) => source.id));
    const fromEvidence = new Set(from.evidence.map((entry) => entry.id));
    const toEvidence = new Set(to.evidence.map((entry) => entry.id));
    const before = new Map(fromCoverage.parameters.map(({ id, status }) => [id, status]));
    const rankV2 = { "not-applicable": 0, absent: 1, conflicting: 1, partial: 2, satisfied: 3 } as const;
    return CaseFileDiffSchema.parse({
      from: { caseHandle: from.binding.caseHandle, percent: fromPercent, verdict: fromCoverage.verdict, producedAt: from.producedAt },
      to: { caseHandle: to.binding.caseHandle, percent: toPercent, verdict: toCoverage.verdict, producedAt: to.producedAt },
      sufficiencyDelta: toPercent - fromPercent,
      resolvedRequirements: toCoverage.parameters.filter(({ id, status }) =>
        rankV2[status] > rankV2[before.get(id) ?? "absent"]).map(({ id }) => id),
      regressedRequirements: toCoverage.parameters.filter(({ id, status }) =>
        rankV2[status] < rankV2[before.get(id) ?? "absent"]).map(({ id }) => id),
      addedSources: [...toSources].filter((id) => !fromSources.has(id)),
      removedSources: [...fromSources].filter((id) => !toSources.has(id)),
      addedEvidence: [...toEvidence].filter((id) => !fromEvidence.has(id)).length,
      removedEvidence: [...fromEvidence].filter((id) => !toEvidence.has(id)).length,
      suppliedNamedFiles: [],
      stillNamedButAbsent: [],
      gateChanged: from.gate.decision !== to.gate.decision,
      evidenceChanged: from.evidenceDigest !== to.evidenceDigest,
      pipelineChanged: JSON.stringify(from.schemaVersion === 1 ? null : from.pipeline)
        !== JSON.stringify(to.schemaVersion === 1 ? null : to.pipeline),
    });
  }
  const rank = { absent: 0, partial: 1, present: 2 } as const;
  const before = new Map(from.sufficiency.requirements.map((requirement) => [requirement.id, requirement.status]));
  const fromSources = new Set(from.sources.map((source) => source.id));
  const toSources = new Set(to.sources.map((source) => source.id));
  const fromEvidence = new Set(from.evidence.map((entry) => entry.id));
  const toEvidence = new Set(to.evidence.map((entry) => entry.id));
  const stillAbsent = new Set(to.sufficiency.namedButAbsent.map((entry) => entry.reference.toLowerCase()));
  return CaseFileDiffSchema.parse({
    from: { caseHandle: from.binding.caseHandle, percent: from.sufficiency.percent, verdict: from.sufficiency.verdict, producedAt: from.producedAt },
    to: { caseHandle: to.binding.caseHandle, percent: to.sufficiency.percent, verdict: to.sufficiency.verdict, producedAt: to.producedAt },
    sufficiencyDelta: to.sufficiency.percent - from.sufficiency.percent,
    resolvedRequirements: to.sufficiency.requirements.filter((requirement) => rank[requirement.status] > rank[before.get(requirement.id) ?? "absent"]).map((requirement) => requirement.id),
    regressedRequirements: to.sufficiency.requirements.filter((requirement) => rank[requirement.status] < rank[before.get(requirement.id) ?? "absent"]).map((requirement) => requirement.id),
    addedSources: [...toSources].filter((id) => !fromSources.has(id)),
    removedSources: [...fromSources].filter((id) => !toSources.has(id)),
    addedEvidence: [...toEvidence].filter((id) => !fromEvidence.has(id)).length,
    removedEvidence: [...fromEvidence].filter((id) => !toEvidence.has(id)).length,
    suppliedNamedFiles: from.sufficiency.namedButAbsent.filter((entry) => !stillAbsent.has(entry.reference.toLowerCase())).map((entry) => entry.reference),
    stillNamedButAbsent: to.sufficiency.namedButAbsent.map((entry) => entry.reference),
    gateChanged: from.gate.decision !== to.gate.decision,
    evidenceChanged: from.evidenceDigest !== to.evidenceDigest,
    pipelineChanged: JSON.stringify(from.schemaVersion === 2 ? from.pipeline : null)
      !== JSON.stringify(to.schemaVersion === 2 ? to.pipeline : null),
  });
}
