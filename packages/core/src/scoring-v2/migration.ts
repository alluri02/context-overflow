import { z } from "zod";
import { EvidenceGateSchema } from "../gate.js";
import { SufficiencyReportSchema } from "../sufficiency.js";
import { SufficiencyV2ReportSchema } from "./contracts.js";
import { SufficiencyV2DeltaSchema, compareEvidenceSufficiencyV2 } from "./delta.js";
import type { SufficiencyV2Delta } from "./delta.js";
import type { EvidenceGate } from "../gate.js";
import type { SufficiencyReport } from "../sufficiency.js";
import type { SufficiencyV2Report } from "./contracts.js";

export const SufficiencyV2PairSchema = z.strictObject({
  mode: z.literal("shadow"),
  enforcementAuthority: z.literal("v1"),
  raw: SufficiencyV2ReportSchema,
  prepared: SufficiencyV2ReportSchema.nullable(),
  delta: SufficiencyV2DeltaSchema.nullable(),
}).superRefine((pair, context) => {
  if (pair.raw.phase !== "raw") {
    context.addIssue({ code: "custom", path: ["raw", "phase"], message: "The first report must score raw evidence." });
  }
  if ((pair.prepared === null) !== (pair.delta === null)) {
    context.addIssue({ code: "custom", path: ["delta"], message: "Prepared reports and raw-to-prepared deltas must appear together." });
  }
  if (pair.prepared !== null && pair.prepared.phase !== "prepared") {
    context.addIssue({ code: "custom", path: ["prepared", "phase"], message: "The second report must score prepared evidence." });
  }
  if (pair.prepared !== null && pair.delta !== null) {
    try {
      const expected = compareEvidenceSufficiencyV2(pair.raw, pair.prepared);
      if (JSON.stringify(expected) !== JSON.stringify(pair.delta)) {
        context.addIssue({ code: "custom", path: ["delta"], message: "Attached delta must exactly match the raw and prepared reports." });
      }
    } catch (error) {
      context.addIssue({
        code: "custom",
        path: ["delta"],
        message: error instanceof Error ? error.message : "Raw and prepared reports are incompatible.",
      });
    }
  }
});
export type SufficiencyV2Pair = z.infer<typeof SufficiencyV2PairSchema>;

export const SufficiencyShadowRecordSchema = z.strictObject({
  mode: z.literal("shadow"),
  enforcementAuthority: z.literal("v1"),
  v1: SufficiencyReportSchema,
  v1Gate: EvidenceGateSchema.nullable(),
  v2: SufficiencyV2PairSchema,
});
export type SufficiencyShadowRecord = z.infer<typeof SufficiencyShadowRecordSchema>;

export function createSufficiencyV2Pair(
  raw: SufficiencyV2Report,
  prepared: SufficiencyV2Report | null,
  delta: SufficiencyV2Delta | null,
): SufficiencyV2Pair {
  return SufficiencyV2PairSchema.parse({
    mode: "shadow",
    enforcementAuthority: "v1",
    raw,
    prepared,
    delta,
  });
}

export function createSufficiencyShadowRecord(input: {
  v1: SufficiencyReport;
  v1Gate?: EvidenceGate | null;
  v2: SufficiencyV2Pair;
}): SufficiencyShadowRecord {
  return SufficiencyShadowRecordSchema.parse({
    mode: "shadow",
    enforcementAuthority: "v1",
    v1: input.v1,
    v1Gate: input.v1Gate ?? null,
    v2: input.v2,
  });
}
