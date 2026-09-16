import {
  IntakeOutputSchema,
  PreparedContextSchema,
  scoreSufficiency,
  type LegacyScoreInput,
  type SufficiencyReport,
} from "@context-overflow/core";
import type { CancellationToken } from "./pipeline-ports.js";

export type { LegacyScorePort } from "./pipeline-ports.js";

export async function scoreWithLegacySufficiency(
  input: LegacyScoreInput,
  cancellation: CancellationToken,
): Promise<SufficiencyReport> {
  cancellation.signal.throwIfAborted();
  const intake = IntakeOutputSchema.parse(input.intake);
  const preparedContext = PreparedContextSchema.parse(input.preparedContext);
  cancellation.signal.throwIfAborted();

  const report = scoreSufficiency({
    intent: intake.intent.intent,
    intentStatus: intake.intent.status,
    sources: intake.sources.map(({ artifact }) => ({
      id: artifact.id,
      name: artifact.name,
      content: artifact.content,
    })),
    evidence: preparedContext.context.evidenceManifest,
    readiness: preparedContext.context.readiness,
    integrity: "validated",
  });
  cancellation.signal.throwIfAborted();
  return report;
}
