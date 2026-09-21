import { z } from "zod";
import { DescriptionSchema, HashSchema } from "../source.js";
import { EvidenceCoverageV2WorkflowSchema } from "./contracts.js";
import type { EvidenceCoverageV2Report } from "./decision.js";

export const EvidenceCoverageGateV2Schema = z.strictObject({
  method: z.literal("evidence-coverage-gate-v2"),
  workflow: EvidenceCoverageV2WorkflowSchema,
  requestedAction: z.enum(["read", "write"]),
  decision: z.enum(["proceed", "gather-more-evidence"]),
  enforcement: z.enum(["advisory", "caution", "blocking"]),
  exitCode: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  reportDigest: HashSchema,
  reasons: z.array(DescriptionSchema).max(64),
}).superRefine((gate, context) => {
  if (gate.decision === "proceed"
    && (gate.exitCode !== 0 || gate.enforcement === "blocking")) {
    context.addIssue({
      code: "custom",
      message: "Proceeding Evidence Coverage gates must be advisory or caution with exit code 0.",
    });
  }
  if (gate.decision === "gather-more-evidence"
    && (gate.enforcement !== "blocking" || (gate.exitCode !== 2 && gate.exitCode !== 3))) {
    context.addIssue({
      code: "custom",
      message: "Blocking Evidence Coverage gates must gather more evidence with exit code 2 or 3.",
    });
  }
});
export type EvidenceCoverageGateV2 = z.infer<typeof EvidenceCoverageGateV2Schema>;

export function createEvidenceCoverageGateV2(
  report: EvidenceCoverageV2Report,
  requestedAction: "read" | "write",
): EvidenceCoverageGateV2 {
  const blocking = requestedAction === "write"
    && (report.verdict === "insufficient" || report.verdict === "invalid");
  const decision = blocking ? "gather-more-evidence" as const : "proceed" as const;
  return EvidenceCoverageGateV2Schema.parse({
    method: "evidence-coverage-gate-v2",
    workflow: report.workflow,
    requestedAction,
    decision,
    enforcement: requestedAction === "read" || report.verdict === "sufficient"
      ? "advisory"
      : report.verdict === "partial" ? "caution" : "blocking",
    exitCode: blocking ? report.proposedExitCode : 0,
    reportDigest: report.reportDigest,
    reasons: report.verdict === "sufficient"
      ? []
      : report.verdict === "invalid"
        ? [report.integrity.status === "failed"
          ? report.integrity.reason
          : "Evidence Coverage integrity is invalid."]
      : report.failedGates.length > 0
        ? report.failedGates.map(({ finding }) => finding)
        : report.parameters
          .filter(({ status }) => status !== "satisfied" && status !== "not-applicable")
          .map(({ finding }) => finding),
  });
}
