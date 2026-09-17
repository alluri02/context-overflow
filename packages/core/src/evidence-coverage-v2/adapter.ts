import { z } from "zod";
import type {
  EvidenceCoverageV2BindingContext,
  EvidenceCoverageV2Provenance,
  NormalizedEvidenceCoverageV2Assessment,
} from "./contracts.js";
import {
  EvidenceCoverageV2IdentitySchema,
  EvidenceCoverageV2IntegritySchema,
  EvidenceCoverageV2ProvenanceSchema,
  EvidenceCoverageV2VerifiedFactsSchema,
  EvidenceCoverageV2WorkflowSchema,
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

export const canonicalEvidenceCoverageV2OptimizerAdapter: EvidenceCoverageV2OptimizerAdapter =
  Object.freeze({
    name: "canonical-evidence-coverage-v2-facts",
    normalize: (input: unknown) => input,
  });

const RohitEvidenceCoverageV2Schema = z.strictObject({
  method: z.literal("rohit-evidence-coverage"),
  schema_version: z.literal(2),
  workflow: EvidenceCoverageV2WorkflowSchema,
  binding: EvidenceCoverageV2IdentitySchema,
  integrity: EvidenceCoverageV2IntegritySchema,
  verified_provenance: z.array(EvidenceCoverageV2ProvenanceSchema),
  verified_facts: EvidenceCoverageV2VerifiedFactsSchema,
});

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const rohitEvidenceCoverageV2OptimizerAdapter: EvidenceCoverageV2OptimizerAdapter =
  Object.freeze({
    name: "rohit-evidence-coverage-v2",
    requiresBoundIdentity: true,
    normalize: (input: unknown) => {
      if (record(input) && input.method === "rohit-evidence-coverage"
        && input.schema_version !== 2) {
        throw new EvidenceCoverageV2AdapterError(
          "unsupported-adapter",
          "The Rohit optimizer assessment uses an unsupported schema version.",
        );
      }
      const parsed = RohitEvidenceCoverageV2Schema.parse(input);
      return {
        method: "evidence-coverage-facts-v2",
        schemaVersion: 2,
        workflow: parsed.workflow,
        identity: parsed.binding,
        integrity: parsed.integrity,
        provenance: parsed.verified_provenance,
        facts: parsed.verified_facts,
      };
    },
  });

export class EvidenceCoverageV2AdapterError extends Error {
  override readonly name = "EvidenceCoverageV2AdapterError";
  readonly code:
    | "invalid-assessment"
    | "identity-mismatch"
    | "unknown-citation"
    | "unsupported-adapter";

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

function sameOccurrence(
  left: Extract<EvidenceCoverageV2Provenance, {
    kind: "visible-evidence" | "verified-retrieval";
  }>["occurrence"],
  right: EvidenceCoverageV2BindingContext["evidenceOccurrences"][number],
): boolean {
  return left.evidenceId === right.evidenceId
    && left.sourceId === right.sourceId
    && left.category === right.category
    && left.hash === right.hash
    && left.range.utf16.start === right.range.utf16.start
    && left.range.utf16.end === right.range.utf16.end
    && left.range.utf8.start === right.range.utf8.start
    && left.range.utf8.end === right.range.utf8.end;
}

function sameRequest(
  left: Extract<EvidenceCoverageV2Provenance, { kind: "request-classification" }>,
  right: EvidenceCoverageV2BindingContext["request"],
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

function validateProvenance(
  assessment: NormalizedEvidenceCoverageV2Assessment,
  context: EvidenceCoverageV2BindingContext,
): void {
  const requestFacts = assessment.provenance.filter(
    (item): item is Extract<EvidenceCoverageV2Provenance, { kind: "request-classification" }> =>
      item.kind === "request-classification",
  );
  if (requestFacts.length !== 1 || !sameRequest(requestFacts[0]!, context.request)) {
    throw new EvidenceCoverageV2AdapterError(
      "identity-mismatch",
      "The optimizer request/classification provenance does not match the exact prepared request.",
    );
  }
  const currentEvidence = new Map(
    context.evidenceOccurrences.map((occurrence) => [occurrence.evidenceId, occurrence]),
  );
  for (const provenance of assessment.provenance) {
    if (provenance.kind === "visible-evidence" || provenance.kind === "verified-retrieval") {
      const current = currentEvidence.get(provenance.occurrence.evidenceId);
      const valid = current !== undefined && sameOccurrence(provenance.occurrence, current)
        && (provenance.kind !== "visible-evidence" || current.visible)
        && (provenance.kind !== "verified-retrieval"
          || provenance.retrievalHandle === current.retrievalHandle);
      if (!valid) {
        throw new EvidenceCoverageV2AdapterError(
          "unknown-citation",
          `Verified provenance "${provenance.id}" does not identify an exact current evidence occurrence.`,
        );
      }
    }
    if (provenance.kind === "authorized-source-resolution") {
      const unknown = provenance.diagnosticEvidenceIds.find((id) => !currentEvidence.has(id));
      if (unknown !== undefined) {
        throw new EvidenceCoverageV2AdapterError(
          "unknown-citation",
          `Source resolution "${provenance.id}" cites diagnostic evidence outside the current preparation.`,
        );
      }
    }
  }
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
      `Optimizer adapter "${adapter.name}" requires the identity captured when the facts were produced.`,
    );
  }
  if (envelope.assessedIdentity !== undefined
    && !sameIdentity(envelope.assessedIdentity, context.identity)) {
    throw new EvidenceCoverageV2AdapterError(
      "identity-mismatch",
      "The optimizer facts were produced for a different preparation identity.",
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
      `Optimizer adapter "${adapter.name}" could not normalize its verified facts.`,
      { cause: error },
    );
  }
  const parsed = NormalizedEvidenceCoverageV2AssessmentSchema.safeParse(mapped);
  if (!parsed.success) {
    throw new EvidenceCoverageV2AdapterError(
      "invalid-assessment",
      `Optimizer adapter "${adapter.name}" returned malformed verified facts.`,
      { cause: parsed.error },
    );
  }
  if (!sameIdentity(parsed.data.identity, context.identity)) {
    throw new EvidenceCoverageV2AdapterError(
      "identity-mismatch",
      "The optimizer facts do not identify the exact current case, prepared package, payload, and preparation epoch.",
    );
  }
  validateProvenance(parsed.data, context);
  try {
    scoreEvidenceCoverageV2(parsed.data, registry);
  } catch (error) {
    throw new EvidenceCoverageV2AdapterError(
      "invalid-assessment",
      "The verified facts are contradictory, ungrounded, or incompatible with the selected profile.",
      { cause: error },
    );
  }
  return deepFreeze(parsed.data);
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
