import { z } from "zod";
import { EvidenceGateSchema } from "../gate.js";
import { SufficiencyReportSchema } from "../sufficiency.js";
import { PreparedSufficiencyV2ResultSchema } from "./contracts.js";
import type { EvidenceGate } from "../gate.js";
import type { SufficiencyReport } from "../sufficiency.js";
import type { PreparedSufficiencyV2Result } from "./contracts.js";

export const SufficiencyShadowRecordSchema = z.strictObject({
  mode: z.literal("shadow"),
  enforcementAuthority: z.literal("v1"),
  v1: SufficiencyReportSchema,
  v1Gate: EvidenceGateSchema.nullable(),
  v2Prepared: PreparedSufficiencyV2ResultSchema,
});
export type SufficiencyShadowRecord = z.infer<typeof SufficiencyShadowRecordSchema>;

export function createSufficiencyShadowRecord(input: {
  v1: SufficiencyReport;
  v1Gate?: EvidenceGate | null;
  v2Prepared: PreparedSufficiencyV2Result;
}): SufficiencyShadowRecord {
  return SufficiencyShadowRecordSchema.parse({
    mode: "shadow",
    enforcementAuthority: "v1",
    v1: input.v1,
    v1Gate: input.v1Gate ?? null,
    v2Prepared: input.v2Prepared,
  });
}
