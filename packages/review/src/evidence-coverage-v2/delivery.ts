import {
  HashSchema,
  TextSchema,
  hashText,
  type EvidenceCoverageV2Report,
} from "@context-overflow/core";
import { z } from "zod";

export const PARTIAL_EVIDENCE_WARNING = "[PARTIAL EVIDENCE]" as const;

export const EvidenceCoverageDeliveryProjectionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  status: z.enum(["sendable", "blocked"]),
  text: TextSchema.nullable(),
  textHash: HashSchema.nullable(),
  warning: TextSchema.nullable(),
}).superRefine((projection, context) => {
  const sendable = projection.status === "sendable";
  if (sendable !== (projection.text !== null && projection.textHash !== null)
    || (projection.text !== null && hashText(projection.text) !== projection.textHash)) {
    context.addIssue({
      code: "custom",
      message: "The delivery projection must bind exactly one sendable text and digest.",
    });
  }
});
export type EvidenceCoverageDeliveryProjection =
  z.infer<typeof EvidenceCoverageDeliveryProjectionSchema>;

function partialWarning(report: EvidenceCoverageV2Report): string {
  const gaps = report.parameters
    .filter(({ status }) => status !== "satisfied" && status !== "not-applicable")
    .map(({ label, finding }) => `- ${label}: ${finding}`);
  return [
    PARTIAL_EVIDENCE_WARNING,
    "",
    ...gaps,
    "",
    "Work only from the available evidence and resolved source scope. Do not infer unsupported facts.",
    ...(report.workflow === "bug-fix"
      ? [
        "Do not modify unrelated files.",
        "This evidence assessment does not prove that a change is validated or regression-free.",
      ]
      : []),
  ].join("\n");
}

export function createEvidenceCoverageDeliveryProjection(
  report: EvidenceCoverageV2Report,
  baseText: string,
): EvidenceCoverageDeliveryProjection {
  if (report.verdict === "insufficient" || report.verdict === "invalid") {
    return EvidenceCoverageDeliveryProjectionSchema.parse({
      schemaVersion: 1,
      status: "blocked",
      text: null,
      textHash: null,
      warning: null,
    });
  }
  const warning = report.verdict === "partial" ? partialWarning(report) : null;
  const text = warning === null ? baseText : `${warning}\n\n${baseText}`;
  return EvidenceCoverageDeliveryProjectionSchema.parse({
    schemaVersion: 1,
    status: "sendable",
    text,
    textHash: hashText(text),
    warning,
  });
}
