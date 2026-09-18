import { z } from "zod";
import {
  ContextWarningSchema, DescriptionSchema, EvidenceIdSchema, EvidenceSpanSchema, HashSchema,
  EvidenceCoverageGateV2Schema, EvidenceCoverageV2ProjectionSchema, EvidenceCoverageV2ReportSchema,
  IdentifierSchema, IntentSchema, ReadinessSchema, RetrievalHandleSchema, SourceRangeSchema,
  SufficiencyReportSchema, EvidenceGateSchema, TextSchema, TokenChangeSchema,
  createEvidenceCoverageGateV2, hashText,
} from "@context-overflow/core";
import { PipelineCaseFileProjectionSchema, ReviewBindingSchema } from "@context-overflow/review";

export const CASEFILE_LIMITS = Object.freeze({
  maxEvidence: 4_096,
  maxOmissions: 2_048,
  maxSources: 32,
  maxBytes: 16 * 1024 * 1024,
});

export class CaseFileError extends Error {
  override readonly name = "CaseFileError";
  readonly code: "invalid-case-file" | "unsupported-version" | "digest-mismatch" | "evidence-mismatch" | "size-limit" | "unreadable";

  constructor(code: CaseFileError["code"], message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const CaseFileEvidenceSchema = z.strictObject({
  id: EvidenceIdSchema,
  sourceId: IdentifierSchema,
  category: EvidenceSpanSchema.shape.category,
  range: SourceRangeSchema,
  hash: HashSchema,
  content: TextSchema,
  priority: z.number().int().min(0).max(100),
  visible: z.boolean(),
}).superRefine((entry, context) => {
  if (entry.hash !== hashText(entry.content)) {
    context.addIssue({ code: "custom", path: ["hash"], message: "Evidence hash must match the exact recorded occurrence bytes." });
  }
});

export const CaseFileOmissionSchema = z.strictObject({
  transformationId: IdentifierSchema,
  operation: z.enum(["collapse-repetition", "fold-success", "reduce-boilerplate", "scope-omission", "restore"]),
  sourceId: IdentifierSchema,
  range: SourceRangeSchema,
  retrievalHandle: RetrievalHandleSchema,
  utf8Bytes: Count,
});

export const CaseFilePipelineOmissionSchema = CaseFileOmissionSchema.extend({
  content: TextSchema.nullable(),
}).superRefine((entry, context) => {
  if (entry.content === null) return;
  if (Buffer.byteLength(entry.content, "utf8") !== entry.utf8Bytes
    || entry.content.length !== entry.range.utf16.end - entry.range.utf16.start) {
    context.addIssue({
      code: "custom",
      path: ["content"],
      message: "Embedded omission content must match the recorded UTF-8 byte length and UTF-16 range.",
    });
  }
  if (`blob:${hashText(entry.content)}` !== entry.retrievalHandle) {
    context.addIssue({
      code: "custom",
      path: ["content"],
      message: "Embedded omission content must match its retrieval handle.",
    });
  }
});

export const CaseFileSourceSchema = z.strictObject({
  id: IdentifierSchema,
  name: DescriptionSchema,
  type: z.string().min(1),
  hash: HashSchema,
  handle: RetrievalHandleSchema,
  utf8Bytes: Count,
  evidenceCount: Count,
  omissionCount: Count,
  supplied: z.literal(true),
});

const CaseFileBodyBaseShape = {
  kind: z.literal("context-overflow-case-file"),
  producer: z.strictObject({ name: z.literal("context-overflow"), version: DescriptionSchema }),
  producedAt: z.iso.datetime({ offset: true }),
  task: z.strictObject({
    request: DescriptionSchema.nullable(),
    intent: IntentSchema.nullable(),
    intentStatus: z.enum(["inferred", "explicit", "ambiguous", "unknown"]),
  }),
  binding: ReviewBindingSchema,
  readiness: ReadinessSchema,
  tokenChange: TokenChangeSchema,
  sources: z.array(CaseFileSourceSchema).min(1).max(CASEFILE_LIMITS.maxSources),
  evidence: z.array(CaseFileEvidenceSchema).max(CASEFILE_LIMITS.maxEvidence),
  warnings: z.array(ContextWarningSchema),
  preparedTextHash: HashSchema,
  preparedTextUtf8Bytes: Count,
  evidenceDigest: HashSchema,
  replayPromptHash: HashSchema,
} as const;

export const LegacyCaseFileBodySchema = z.strictObject({
  ...CaseFileBodyBaseShape,
  schemaVersion: z.literal(1),
  method: z.literal("case-file-v1"),
  sufficiency: SufficiencyReportSchema,
  gate: EvidenceGateSchema,
  omissions: z.array(CaseFileOmissionSchema).max(CASEFILE_LIMITS.maxOmissions),
});

export const CaseFileOmissionPortabilitySchema = z.strictObject({
  status: z.enum(["none", "embedded", "partial", "handle-only"]),
  embeddedCount: Count,
  handleOnlyCount: Count,
});

const HistoricalPipelineCaseFileProjectionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  assessment: PipelineCaseFileProjectionSchema.shape.assessment,
  projection: PipelineCaseFileProjectionSchema.shape.projection,
  projectionIdentity: PipelineCaseFileProjectionSchema.shape.projectionIdentity,
  classification: PipelineCaseFileProjectionSchema.shape.classification,
  classificationEnvelope: PipelineCaseFileProjectionSchema.shape.classificationEnvelope,
  policy: z.strictObject({
    classifierVersion: IdentifierSchema,
    analysisVersion: IdentifierSchema,
    reductionPolicy: z.strictObject({ id: z.literal("reversible"), version: z.literal("v1") }),
    protectionVersion: z.enum(["passthrough-v1", "evidence-protection-v1"]),
    verificationVersion: z.enum(["passthrough-v1", "evidence-integrity-v1"]),
  }),
  legacyScore: SufficiencyReportSchema,
  evidenceCoverageV2: EvidenceCoverageV2ProjectionSchema.optional(),
  protection: z.discriminatedUnion("implementation", [
    z.strictObject({
      implementation: z.literal("passthrough-v1"),
      status: z.literal("not-implemented"),
    }),
    z.strictObject({
      implementation: z.literal("evidence-protection-v1"),
      status: z.literal("protected"),
    }),
  ]),
  verification: z.discriminatedUnion("source", [
    z.strictObject({
      source: z.literal("verification-placeholder-v1"),
      implementation: z.literal("passthrough-v1"),
      status: z.literal("not-implemented"),
      decision: z.literal("not-evaluated"),
      verificationScore: z.null(),
    }),
    z.strictObject({
      source: z.literal("evidence-integrity-v1"),
      implementation: z.literal("evidence-integrity-v1"),
      status: z.literal("verified"),
      decision: z.enum(["passed", "failed"]),
      verificationScore: z.union([z.literal(0), z.literal(1)]),
    }),
  ]),
  cq: PipelineCaseFileProjectionSchema.shape.cq,
});

export const PipelineCaseFileBodySchema = z.strictObject({
  ...CaseFileBodyBaseShape,
  schemaVersion: z.literal(2),
  method: z.literal("case-file-v2"),
  sufficiency: SufficiencyReportSchema,
  gate: EvidenceGateSchema,
  omissions: z.array(CaseFilePipelineOmissionSchema).max(CASEFILE_LIMITS.maxOmissions),
  portable: z.strictObject({
    omissions: CaseFileOmissionPortabilitySchema,
  }),
  pipeline: HistoricalPipelineCaseFileProjectionSchema,
}).superRefine((body, context) => {
  const actual = omissionPortability({ schemaVersion: 1, omissions: body.omissions });
  const recorded = body.portable.omissions;
  if (recorded.embeddedCount !== actual.embeddedCount
    || recorded.handleOnlyCount !== actual.handleOnlyCount
    || recorded.status !== actual.status) {
    context.addIssue({
      code: "custom",
      path: ["portable", "omissions"],
      message: "Portable omission status and counts must describe the omission bytes actually embedded in this export.",
    });
  }
  if (stableCanonicalJson(body.pipeline.legacyScore) !== stableCanonicalJson(body.sufficiency)) {
    context.addIssue({
      code: "custom",
      path: ["pipeline", "legacyScore"],
      message: "The pipeline legacy score must be the same report shown by the case-file gate.",
    });
  }
  if ("pipeline" in body.binding) {
    const binding = body.binding.pipeline;
    const binary = body.pipeline.classificationEnvelope.binary;
    const bindingClassification = "label" in binding.classification ? binding.classification : null;
    const sourceBindings = binary.inputBinding.sourceBindings.map(({ id, hash }) => ({ sourceId: id, hash }));
    if (body.pipeline.assessment.handle !== binding.assessment.handle
      || body.pipeline.assessment.digest !== binding.assessment.digest
      || body.pipeline.assessment.schemaVersion !== binding.assessment.schemaVersion
      || body.pipeline.projectionIdentity.digest !== binding.projection.digest
      || body.pipeline.projectionIdentity.schemaVersion !== binding.projection.schemaVersion
      || body.pipeline.projectionIdentity.kind !== binding.projection.kind
      || binary.inputBinding.taskHash !== binding.task
      || stableCanonicalJson(sourceBindings) !== stableCanonicalJson(binding.sources)
      || bindingClassification === null
      || body.pipeline.classification.label !== bindingClassification.label
      || body.pipeline.classification.routing !== bindingClassification.routing
      || body.pipeline.classification.classifierVersion !== bindingClassification.classifierVersion
      || body.pipeline.policy.classifierVersion !== binding.policy.classifierVersion
      || body.pipeline.policy.analysisVersion !== binding.policy.analysisVersion
      || body.pipeline.policy.reductionPolicy.version !== binding.policy.reductionPolicyVersion) {
      context.addIssue({
        code: "custom",
        path: ["pipeline"],
        message: "Pipeline metadata must match the additive review binding and classification input binding.",
      });
    }
  } else {
    context.addIssue({
      code: "custom",
      path: ["binding"],
      message: "A pipeline case file requires a versioned pipeline review binding.",
    });
  }
});

export const PipelineCaseFileBodyV3Schema = z.strictObject({
  ...CaseFileBodyBaseShape,
  schemaVersion: z.literal(3),
  method: z.literal("case-file-v3"),
  evidenceCoverage: EvidenceCoverageV2ReportSchema,
  gate: EvidenceCoverageGateV2Schema,
  delivery: z.strictObject({
    sidecarDigest: HashSchema,
    deliveryDigest: HashSchema,
    status: z.enum(["sendable", "blocked"]),
    textHash: HashSchema.nullable(),
  }),
  omissions: z.array(CaseFilePipelineOmissionSchema).max(CASEFILE_LIMITS.maxOmissions),
  portable: z.strictObject({
    omissions: CaseFileOmissionPortabilitySchema,
  }),
  pipeline: PipelineCaseFileProjectionSchema,
}).superRefine((body, context) => {
  const actual = omissionPortability({ schemaVersion: 3, omissions: body.omissions });
  if (stableCanonicalJson(body.portable.omissions) !== stableCanonicalJson(actual)) {
    context.addIssue({
      code: "custom",
      path: ["portable", "omissions"],
      message: "Portable omission status must describe the embedded omission content.",
    });
  }
  if (body.gate.reportDigest !== body.evidenceCoverage.reportDigest) {
    context.addIssue({
      code: "custom",
      path: ["gate", "reportDigest"],
      message: "The case-file gate must bind the exact Evidence Coverage report.",
    });
  }
  if (stableCanonicalJson(body.gate) !== stableCanonicalJson(
    createEvidenceCoverageGateV2(
      body.evidenceCoverage,
      body.gate.requestedAction,
    ),
  )) {
    context.addIssue({
      code: "custom",
      path: ["gate"],
      message: "The case-file gate does not match the Evidence Coverage report.",
    });
  }
  const sendable = body.evidenceCoverage.verdict === "sufficient"
    || body.evidenceCoverage.verdict === "partial";
  if (sendable !== (body.delivery.status === "sendable"
    && body.delivery.textHash !== null)) {
    context.addIssue({
      code: "custom",
      path: ["delivery"],
      message: "The case-file delivery identity must agree with the Evidence Coverage verdict.",
    });
  }
  if (!("schemaVersion" in body.binding) || body.binding.schemaVersion !== 3) {
    context.addIssue({
      code: "custom",
      path: ["binding"],
      message: "A case-file v3 export requires a v3 pipeline review binding.",
    });
    return;
  }
  const binding = body.binding.pipeline;
  const binary = body.pipeline.classificationEnvelope.binary;
  const sourceBindings = binary.inputBinding.sourceBindings.map(({ id, hash }) => ({ sourceId: id, hash }));
  if (body.pipeline.assessment.handle !== binding.assessment.handle
    || body.pipeline.assessment.digest !== binding.assessment.digest
    || body.pipeline.projectionIdentity.digest !== binding.projection.digest
    || body.delivery.sidecarDigest !== binding.evidenceCoverage.digest
    || body.delivery.deliveryDigest !== binding.evidenceCoverage.deliveryDigest
    || body.evidenceCoverage.identity.caseHandle !== body.binding.caseHandle
    || body.evidenceCoverage.identity.packageDigest !== body.binding.packageDigest
    || body.evidenceCoverage.identity.payloadDigest !== body.binding.payloadDigest
    || body.evidenceCoverage.identity.preparationRevision !== body.binding.casePreparation.revision
    || body.evidenceCoverage.identity.preparationDigest !== body.binding.casePreparation.digest
    || binary.inputBinding.taskHash !== binding.task
    || stableCanonicalJson(sourceBindings) !== stableCanonicalJson(binding.sources)) {
    context.addIssue({
      code: "custom",
      path: ["pipeline"],
      message: "Case-file v3 metadata must match the review, sidecar, and classification bindings.",
    });
  }
});

// Everything a later reader must be able to re-verify, hashed as one canonical body.
export const CaseFileBodySchema = z.discriminatedUnion("schemaVersion", [
  LegacyCaseFileBodySchema,
  PipelineCaseFileBodySchema,
  PipelineCaseFileBodyV3Schema,
]);

export type LegacyCaseFileBody = z.infer<typeof LegacyCaseFileBodySchema>;
export type PipelineCaseFileBody = z.infer<typeof PipelineCaseFileBodySchema>;
export type PipelineCaseFileBodyV3 = z.infer<typeof PipelineCaseFileBodyV3Schema>;
export type CaseFileBody = z.infer<typeof CaseFileBodySchema>;

export type EvidenceDigestInput = CaseFileBody;

// Identity of the evidence itself, independent of which review generation produced it, so two
// runs over the same artifacts are comparable and a later rerun is diffable.
export function digestEvidence(input: EvidenceDigestInput): string {
  return hashText(JSON.stringify({
    task: input.task,
    readiness: input.readiness,
    scoring: input.schemaVersion === 3
      ? {
        coverage: input.evidenceCoverage.coverage,
        verdict: input.evidenceCoverage.verdict,
        parameters: input.evidenceCoverage.parameters.map(({ id, status }) => ({ id, status })),
      }
      : { sufficiency: input.sufficiency, gate: input.gate },
    sources: input.sources.map((source) => ({ id: source.id, type: source.type, hash: source.hash, utf8Bytes: source.utf8Bytes })),
    evidence: input.evidence.map((entry) => ({ id: entry.id, hash: entry.hash, category: entry.category, priority: entry.priority, visible: entry.visible })),
    omissions: input.omissions.map((omission) => ({ transformationId: omission.transformationId, operation: omission.operation, retrievalHandle: omission.retrievalHandle })),
    warnings: input.warnings,
    preparedTextHash: input.preparedTextHash,
  }));
}

const LegacyCaseFileSchema = z.strictObject({
  ...LegacyCaseFileBodySchema.shape,
  bodyDigest: HashSchema,
});

const PipelineCaseFileSchema = PipelineCaseFileBodySchema.safeExtend({
  bodyDigest: HashSchema,
});
const PipelineCaseFileV3Schema = PipelineCaseFileBodyV3Schema.safeExtend({
  bodyDigest: HashSchema,
});

export const CaseFileSchema = z.discriminatedUnion("schemaVersion", [
  LegacyCaseFileSchema,
  PipelineCaseFileSchema,
  PipelineCaseFileV3Schema,
]);

export type CaseFile = z.infer<typeof CaseFileSchema>;
export type CaseFileEvidence = z.infer<typeof CaseFileEvidenceSchema>;
export type CaseFileOmission = z.infer<typeof CaseFileOmissionSchema>;
export type CaseFilePipelineOmission = z.infer<typeof CaseFilePipelineOmissionSchema>;
export type CaseFileOmissionPortability = z.infer<typeof CaseFileOmissionPortabilitySchema>;

export function omissionPortability(input: {
  readonly schemaVersion: 1 | 2 | 3;
  readonly omissions: readonly unknown[];
  readonly portable?: { readonly omissions: CaseFileOmissionPortability };
}): CaseFileOmissionPortability {
  if ((input.schemaVersion === 2 || input.schemaVersion === 3) && input.portable !== undefined) {
    return input.portable.omissions;
  }
  const embeddedCount = input.omissions.filter((entry) =>
    typeof entry === "object" && entry !== null && "content" in entry
      && (entry as { readonly content?: string | null }).content !== undefined
      && (entry as { readonly content?: string | null }).content !== null).length;
  const handleOnlyCount = input.omissions.length - embeddedCount;
  return {
    status: input.omissions.length === 0 ? "none"
      : embeddedCount === 0 ? "handle-only"
        : handleOnlyCount === 0 ? "embedded" : "partial",
    embeddedCount,
    handleOnlyCount,
  };
}

function stableCanonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableCanonicalJson(entry)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) =>
      `${JSON.stringify(key)}:${stableCanonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// Legacy v1 intentionally retains its historical replacer-array digest semantics.
export function canonicalBody(body: CaseFileBody): string {
  if (body.schemaVersion === 1) {
    return JSON.stringify(body, Object.keys(LegacyCaseFileBodySchema.shape).sort());
  }
  return stableCanonicalJson(body);
}

export function digestBody(body: CaseFileBody): string {
  return hashText(canonicalBody(body));
}

export function sealCaseFile(body: CaseFileBody): CaseFile {
  const parsed = CaseFileBodySchema.parse(body);
  return CaseFileSchema.parse({ ...parsed, bodyDigest: digestBody(parsed) });
}
