import { z } from "zod";
import { DescriptionSchema, HashSchema } from "../source.js";
import {
  CriterionIdSchema,
  CriterionStateSchema,
  ScoringProfileSchema,
  ScoringV2Error,
  SufficiencyV2ReportSchema,
} from "./contracts.js";
import type { SufficiencyV2Report } from "./contracts.js";

export const CriterionDeltaSchema = z.strictObject({
  criterion: CriterionIdSchema,
  rawState: CriterionStateSchema,
  preparedState: CriterionStateSchema,
  rawLowerPermille: z.number().int().min(0).max(1000),
  preparedLowerPermille: z.number().int().min(0).max(1000),
  lowerDeltaPermille: z.number().int().min(-1000).max(1000),
  rawUpperPermille: z.number().int().min(0).max(1000),
  preparedUpperPermille: z.number().int().min(0).max(1000),
  upperDeltaPermille: z.number().int().min(-1000).max(1000),
});
export type CriterionDelta = z.infer<typeof CriterionDeltaSchema>;

export const SufficiencyV2DeltaSchema = z.strictObject({
  method: z.literal("developer-workflow-evidence-sufficiency-delta-v2"),
  schemaVersion: z.literal(2),
  lineageId: HashSchema,
  profile: ScoringProfileSchema,
  profileVersion: DescriptionSchema,
  profileHash: HashSchema,
  rubricVersion: DescriptionSchema,
  rubricHash: HashSchema,
  scoringSpecVersion: DescriptionSchema,
  scoringSpecHash: HashSchema,
  rawPercent: z.number().int().min(0).max(100),
  preparedPercent: z.number().int().min(0).max(100),
  percentDelta: z.number().int().min(-100).max(100),
  rawAssessedWeightBps: z.number().int().min(0).max(10_000),
  preparedAssessedWeightBps: z.number().int().min(0).max(10_000),
  assessedWeightDeltaBps: z.number().int().min(-10_000).max(10_000),
  criteria: z.array(CriterionDeltaSchema).length(CriterionIdSchema.options.length),
});
export type SufficiencyV2Delta = z.infer<typeof SufficiencyV2DeltaSchema>;

function requireSame(raw: SufficiencyV2Report, prepared: SufficiencyV2Report, field: keyof SufficiencyV2Report): void {
  if (raw[field] !== prepared[field]) {
    throw new ScoringV2Error(`Raw and prepared reports have incompatible ${field}.`);
  }
}

export function compareEvidenceSufficiencyV2(
  rawInput: SufficiencyV2Report,
  preparedInput: SufficiencyV2Report,
): SufficiencyV2Delta {
  const raw = SufficiencyV2ReportSchema.parse(rawInput);
  const prepared = SufficiencyV2ReportSchema.parse(preparedInput);
  if (raw.phase !== "raw" || prepared.phase !== "prepared") {
    throw new ScoringV2Error("A raw-to-prepared delta requires reports in raw then prepared order.");
  }
  if (raw.lineage.lineageId !== prepared.lineage.lineageId) {
    throw new ScoringV2Error("Raw and prepared reports do not share source lineage.");
  }
  if (prepared.lineage.parentSnapshotHash !== raw.lineage.sourceSnapshotHash) {
    throw new ScoringV2Error("Prepared report is not derived from the raw source snapshot.");
  }
  for (const field of [
    "profile",
    "profileVersion",
    "profileHash",
    "rubricVersion",
    "rubricHash",
    "scoringSpecVersion",
    "scoringSpecHash",
  ] as const) {
    requireSame(raw, prepared, field);
  }
  const criteria = CriterionIdSchema.options.map((criterion) => {
    const before = raw.criteria.find((entry) => entry.criterion === criterion);
    const after = prepared.criteria.find((entry) => entry.criterion === criterion);
    if (before === undefined || after === undefined) {
      throw new ScoringV2Error(`Missing criterion ${criterion} in a delta input.`);
    }
    return CriterionDeltaSchema.parse({
      criterion,
      rawState: before.state,
      preparedState: after.state,
      rawLowerPermille: before.lowerPermille,
      preparedLowerPermille: after.lowerPermille,
      lowerDeltaPermille: after.lowerPermille - before.lowerPermille,
      rawUpperPermille: before.upperPermille,
      preparedUpperPermille: after.upperPermille,
      upperDeltaPermille: after.upperPermille - before.upperPermille,
    });
  });
  return SufficiencyV2DeltaSchema.parse({
    method: "developer-workflow-evidence-sufficiency-delta-v2",
    schemaVersion: 2,
    lineageId: raw.lineage.lineageId,
    profile: raw.profile,
    profileVersion: raw.profileVersion,
    profileHash: raw.profileHash,
    rubricVersion: raw.rubricVersion,
    rubricHash: raw.rubricHash,
    scoringSpecVersion: raw.scoringSpecVersion,
    scoringSpecHash: raw.scoringSpecHash,
    rawPercent: raw.composite.percent,
    preparedPercent: prepared.composite.percent,
    percentDelta: prepared.composite.percent - raw.composite.percent,
    rawAssessedWeightBps: raw.composite.assessedWeightBps,
    preparedAssessedWeightBps: prepared.composite.assessedWeightBps,
    assessedWeightDeltaBps: prepared.composite.assessedWeightBps - raw.composite.assessedWeightBps,
    criteria,
  });
}
