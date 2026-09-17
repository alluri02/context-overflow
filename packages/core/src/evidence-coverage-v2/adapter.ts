import type {
  EvidenceCoverageV2BindingContext,
  NormalizedEvidenceCoverageV2Assessment,
} from "./contracts.js";
import {
  NormalizedEvidenceCoverageV2AssessmentSchema,
} from "./contracts.js";
import { decideEvidenceCoverageV2 } from "./decision.js";
import type { EvidenceCoverageV2Report } from "./decision.js";
import { evidenceCoverageV2Registry } from "./profiles.js";
import { scoreEvidenceCoverageV2 } from "./score.js";

export interface EvidenceCoverageV2OptimizerAdapter {
  readonly name: string;
  readonly requiresBoundIdentity?: boolean;
  normalize(input: unknown, context: EvidenceCoverageV2BindingContext): unknown;
}

export interface EvidenceCoverageV2AssessmentEnvelope {
  readonly value: unknown;
  readonly adapter?: EvidenceCoverageV2OptimizerAdapter;
  readonly assessedIdentity?: EvidenceCoverageV2BindingContext["identity"];
}

export const canonicalEvidenceCoverageV2OptimizerAdapter: EvidenceCoverageV2OptimizerAdapter = Object.freeze({
  name: "canonical-evidence-coverage-v2",
  normalize: (input: unknown) => input,
});

export class EvidenceCoverageV2AdapterError extends Error {
  override readonly name = "EvidenceCoverageV2AdapterError";
  readonly code: "invalid-assessment" | "identity-mismatch" | "unknown-citation";

  constructor(code: EvidenceCoverageV2AdapterError["code"], message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

function sameIdentity(
  left: NormalizedEvidenceCoverageV2Assessment["identity"],
  right: EvidenceCoverageV2BindingContext["identity"],
): boolean {
  return left.caseHandle === right.caseHandle
    && left.packageId === right.packageId
    && left.packageDigest === right.packageDigest
    && left.payloadDigest === right.payloadDigest
    && left.preparationRevision === right.preparationRevision
    && left.preparationDigest === right.preparationDigest;
}

export function normalizeEvidenceCoverageV2Assessment(
  envelope: EvidenceCoverageV2AssessmentEnvelope,
  context: EvidenceCoverageV2BindingContext,
  registry = evidenceCoverageV2Registry,
): NormalizedEvidenceCoverageV2Assessment {
  const adapter = envelope.adapter ?? canonicalEvidenceCoverageV2OptimizerAdapter;
  if (adapter.requiresBoundIdentity === true && envelope.assessedIdentity === undefined) {
    throw new EvidenceCoverageV2AdapterError(
      "identity-mismatch",
      `Optimizer adapter "${adapter.name}" requires the identity captured when the assessment was produced.`,
    );
  }
  if (envelope.assessedIdentity !== undefined && !sameIdentity(envelope.assessedIdentity, context.identity)) {
    throw new EvidenceCoverageV2AdapterError(
      "identity-mismatch",
      "The optimizer assessment was produced for a different preparation identity.",
    );
  }
  let mapped: unknown;
  try {
    mapped = adapter.normalize(envelope.value, context);
  } catch (error) {
    if (error instanceof EvidenceCoverageV2AdapterError) {
      throw error;
    }
    throw new EvidenceCoverageV2AdapterError(
      "invalid-assessment",
      `Optimizer adapter "${adapter.name}" could not normalize its assessment.`,
      { cause: error },
    );
  }
  const parsed = NormalizedEvidenceCoverageV2AssessmentSchema.safeParse(mapped);
  if (!parsed.success) {
    throw new EvidenceCoverageV2AdapterError(
      "invalid-assessment",
      `Optimizer adapter "${adapter.name}" returned an invalid normalized assessment.`,
      { cause: parsed.error },
    );
  }
  if (!sameIdentity(parsed.data.identity, context.identity)) {
    throw new EvidenceCoverageV2AdapterError(
      "identity-mismatch",
      "The optimizer assessment does not identify the exact current case, prepared package, and payload.",
    );
  }
  const currentEvidence = new Set(context.evidenceIds);
  for (const parameter of parsed.data.parameters) {
    const unknown = parameter.supportingEvidenceIds.find((id) => !currentEvidence.has(id));
    if (unknown !== undefined) {
      throw new EvidenceCoverageV2AdapterError(
        "unknown-citation",
        `Parameter "${parameter.id}" cites evidence that does not belong to the current prepared package.`,
      );
    }
  }
  try {
    scoreEvidenceCoverageV2(parsed.data, registry);
  } catch (error) {
    throw new EvidenceCoverageV2AdapterError(
      "invalid-assessment",
      "The optimizer assessment does not match the selected evidence-coverage profile.",
      { cause: error },
    );
  }
  return parsed.data;
}

export function evaluateEvidenceCoverageV2(
  envelope: EvidenceCoverageV2AssessmentEnvelope,
  context: EvidenceCoverageV2BindingContext,
  registry = evidenceCoverageV2Registry,
): EvidenceCoverageV2Report {
  return decideEvidenceCoverageV2(
    normalizeEvidenceCoverageV2Assessment(envelope, context, registry),
    registry,
  );
}
