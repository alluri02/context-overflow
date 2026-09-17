import { isDeepStrictEqual } from "node:util";
import {
  IntakeOutputSchema,
  OptimizationResultSchema,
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
  const optimization = input.optimization === undefined
    ? undefined
    : OptimizationResultSchema.parse(input.optimization);
  if (optimization !== undefined
    && !isDeepStrictEqual(preparedContext, optimization.noise.preparedContext)) {
    throw new TypeError("Legacy score input must use the prepared context from its optimization result.");
  }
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
    ...(optimization?.classificationEnvelope === undefined
      ? {}
      : { workflow: optimization.classificationEnvelope.binary }),
  });
  cancellation.signal.throwIfAborted();
  return report;
}
