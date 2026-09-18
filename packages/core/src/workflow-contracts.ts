import { z } from "zod";
import {
  DescriptionSchema, HashSchema, IdentifierSchema, SourceRangeSchema, TextSchema, hashText,
} from "./source.js";
import { ArtifactTypeSchema, IntentSchema } from "./contracts.js";
import { IntakeOutputSchema } from "./intake.js";

const BoundedReasonSchema = IdentifierSchema.max(96);
const NonnegativeIntegerSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const WorkflowKindSchema = z.enum(["unit-test-failure", "ci-failure", "runtime-failure"]);
export type WorkflowKind = z.infer<typeof WorkflowKindSchema>;
export const CLASSIFIER_SCHEMA_VERSION = 1 as const;
export const CLASSIFIER_VERSION = "workflow-rules-v1" as const;
export const ClassifierVersionSchema = z.enum(["workflow-rules-v1", "binary-workflow-rules-v1", "binary-workflow-rules-v2"]);
export type ClassifierVersion = z.infer<typeof ClassifierVersionSchema>;

export const WorkflowSourceBindingSchema = z.strictObject({ sourceId: IdentifierSchema, hash: HashSchema });
export type WorkflowSourceBinding = z.infer<typeof WorkflowSourceBindingSchema>;
export const TaskBindingSchema = z.discriminatedUnion("presence", [
  z.strictObject({ presence: z.literal("present"), hash: HashSchema }),
  z.strictObject({ presence: z.literal("absent"), hash: z.null() }),
]);
export type TaskBinding = z.infer<typeof TaskBindingSchema>;

export const ClassificationCitationSchema = z.strictObject({
  kind: z.enum(["task", "source"]), sourceId: IdentifierSchema.nullable(),
  range: SourceRangeSchema.nullable(), reasonCode: BoundedReasonSchema,
}).superRefine((citation, context) => {
  if (citation.kind === "task" && (citation.sourceId !== null || citation.range !== null)) {
    context.addIssue({ code: "custom", path: ["kind"], message: "Task citations cannot bind to a source range." });
  } else if (citation.kind === "source" && (citation.sourceId === null || citation.range === null)) {
    context.addIssue({ code: "custom", path: ["sourceId"], message: "Source citations require a source ID and range." });
  }
});
export type ClassificationCitation = z.infer<typeof ClassificationCitationSchema>;

export const ApplicabilityModeSchema = z.enum(["always", "when-referenced", "when-assertion-values-declared", "optional"]);
export type ApplicabilityMode = z.infer<typeof ApplicabilityModeSchema>;
export const FailureScopeSchema = z.enum(["workflow", "source", "failure"]);
export const SourceScopeSchema = z.enum(["any-source", "named-source", "source-range"]);
export const EvidenceRequirementSchema = z.strictObject({
  requirementId: IdentifierSchema, applicability: ApplicabilityModeSchema,
  failureScope: FailureScopeSchema, sourceScope: SourceScopeSchema, description: DescriptionSchema,
}).superRefine((requirement, context) => {
  if (requirement.sourceScope === "source-range" && requirement.failureScope === "workflow") {
    context.addIssue({ code: "custom", path: ["sourceScope"], message: "A source-range requirement must be scoped to a source or failure." });
  }
});
export type EvidenceRequirement = z.infer<typeof EvidenceRequirementSchema>;
export const EvidenceContractSchema = z.strictObject({
  schemaVersion: z.literal(1), workflow: WorkflowKindSchema,
  requirements: z.array(EvidenceRequirementSchema).min(1).max(64),
}).superRefine((contract, context) => {
  const ids = contract.requirements.map(({ requirementId }) => requirementId);
  if (new Set(ids).size !== ids.length) context.addIssue({ code: "custom", path: ["requirements"], message: "Evidence requirement IDs must be unique." });
});
export type EvidenceContract = z.infer<typeof EvidenceContractSchema>;

const ClassificationBase = {
  schemaVersion: z.literal(CLASSIFIER_SCHEMA_VERSION), classifierVersion: ClassifierVersionSchema,
  task: TaskBindingSchema, taskHash: HashSchema.nullable(),
  sourceBindings: z.array(WorkflowSourceBindingSchema).max(32),
  candidates: z.array(WorkflowKindSchema).max(3),
  reasonCodes: z.array(BoundedReasonSchema).min(1).max(16),
  citations: z.array(ClassificationCitationSchema).max(64),
};
export const WorkflowClassificationSchema = z.discriminatedUnion("status", [
  z.strictObject({ ...ClassificationBase, status: z.literal("classified"), workflow: WorkflowKindSchema, evidenceContract: EvidenceContractSchema }),
  z.strictObject({ ...ClassificationBase, status: z.literal("ambiguous"), workflow: z.null(), evidenceContract: z.null() }),
  z.strictObject({ ...ClassificationBase, status: z.literal("unsupported"), workflow: z.null(), evidenceContract: z.null() }),
]).superRefine((classification, context) => {
  if ((classification.task.presence === "absent") !== (classification.taskHash === null)) {
    context.addIssue({ code: "custom", path: ["taskHash"], message: "Absent tasks must use a null task hash, and present tasks must use a hash." });
  }
  const sourceIds = classification.sourceBindings.map(({ sourceId }) => sourceId);
  if (new Set(sourceIds).size !== sourceIds.length) context.addIssue({ code: "custom", path: ["sourceBindings"], message: "Source bindings must be unique." });
  if (classification.status === "classified") {
    if (classification.candidates.length !== 1 || classification.candidates[0] !== classification.workflow) {
      context.addIssue({ code: "custom", path: ["candidates"], message: "A classified result selects exactly one matching candidate." });
    }
    if (classification.evidenceContract?.workflow !== classification.workflow) {
      context.addIssue({ code: "custom", path: ["evidenceContract"], message: "Evidence contract workflow must match the selected workflow." });
    }
  } else if (classification.candidates.length === 0 && classification.status === "ambiguous") {
    context.addIssue({ code: "custom", path: ["candidates"], message: "Ambiguous results require at least one candidate." });
  } else if (classification.status === "unsupported" && classification.candidates.length !== 0) {
    context.addIssue({ code: "custom", path: ["candidates"], message: "Unsupported results cannot contain candidates." });
  }
});
export type WorkflowClassification = z.infer<typeof WorkflowClassificationSchema>;

export const ClassificationInputSchema = z.strictObject({
  intake: IntakeOutputSchema, task: TextSchema.nullable(), sourceTypes: z.record(IdentifierSchema, ArtifactTypeSchema),
});
export type ClassificationInput = z.infer<typeof ClassificationInputSchema>;
export const ClassificationReasonSchema = z.strictObject({
  code: BoundedReasonSchema, description: DescriptionSchema, weight: NonnegativeIntegerSchema,
});
export type ClassificationReason = z.infer<typeof ClassificationReasonSchema>;

export const WorkflowLabelSchema = z.enum(["ci_failure", "bug_fix"]);
export type WorkflowLabel = z.infer<typeof WorkflowLabelSchema>;
export const WorkflowDecisionTypeSchema = z.enum(["explicit-rule", "score", "fallback"]);
export type WorkflowDecisionType = z.infer<typeof WorkflowDecisionTypeSchema>;
export const WorkflowFeatureSourceSchema = z.enum(["task", "source"]);
export type WorkflowFeatureSource = z.infer<typeof WorkflowFeatureSourceSchema>;
export const WorkflowFeatureSchema = z.strictObject({
  id: IdentifierSchema, source: WorkflowFeatureSourceSchema,
  contribution: z.number().int().min(-100).max(100),
  citation: z.strictObject({ kind: z.enum(["task", "source"]), sourceId: IdentifierSchema.nullable(), range: SourceRangeSchema.nullable() }),
});
export type WorkflowFeature = z.infer<typeof WorkflowFeatureSchema>;
export const BinaryWorkflowSourceBindingSchema = z.strictObject({ id: IdentifierSchema, hash: HashSchema });
export type BinaryWorkflowSourceBinding = z.infer<typeof BinaryWorkflowSourceBindingSchema>;
export const WorkflowInputBindingSchema = z.strictObject({
  taskHash: HashSchema.nullable(),
  sourceBindings: z.array(BinaryWorkflowSourceBindingSchema).max(32),
});
export type WorkflowInputBinding = z.infer<typeof WorkflowInputBindingSchema>;
export const BinaryWorkflowClassificationSchema = z.strictObject({
  schemaVersion: z.literal(1), classifierVersion: z.literal("binary-workflow-rules-v2"),
  label: WorkflowLabelSchema, confidence: z.number().min(0).max(1), decisionType: WorkflowDecisionTypeSchema,
  ciScore: z.number().int().min(0).max(1000), bugFixScore: z.number().int().min(0).max(1000),
  matchedFeatures: z.array(WorkflowFeatureSchema).max(64), ambiguous: z.boolean(), reason: DescriptionSchema,
  inputBinding: WorkflowInputBindingSchema,
}).superRefine((classification, context) => {
  const seen = new Set<string>();
  classification.matchedFeatures.forEach((feature, index) => {
    if (seen.has(feature.id)) context.addIssue({ code: "custom", path: ["matchedFeatures", index, "id"], message: "Workflow feature IDs must be unique." });
    seen.add(feature.id);
    if (feature.citation.kind !== feature.source) context.addIssue({ code: "custom", path: ["matchedFeatures", index, "citation", "kind"], message: "Feature citation kind must match its source." });
    if (feature.source === "task" && (feature.citation.sourceId !== null || feature.citation.range !== null)) context.addIssue({ code: "custom", path: ["matchedFeatures", index, "citation"], message: "Task features cannot cite a source artifact." });
    if (feature.source === "source" && (feature.citation.sourceId === null || feature.citation.range === null)) context.addIssue({ code: "custom", path: ["matchedFeatures", index, "citation"], message: "Source features require an artifact and range citation." });
  });
  const sourceIds = new Set<string>();
  classification.inputBinding.sourceBindings.forEach((binding, index) => {
    if (sourceIds.has(binding.id)) context.addIssue({ code: "custom", path: ["inputBinding", "sourceBindings", index, "id"], message: "Workflow source bindings must be unique." });
    sourceIds.add(binding.id);
  });
  if (classification.decisionType === "fallback" && (!classification.ambiguous || classification.confidence >= 0.6)) context.addIssue({ code: "custom", path: ["decisionType"], message: "Fallback classification must be ambiguous and have confidence below 0.6." });
  if (classification.decisionType === "explicit-rule" && !classification.matchedFeatures.some((feature) => feature.source === "task")) context.addIssue({ code: "custom", path: ["matchedFeatures"], message: "An explicit-rule classification must cite task evidence." });
});
export type BinaryWorkflowClassification = z.infer<typeof BinaryWorkflowClassificationSchema>;

export const BinaryWorkflowRoutingSchema = z.strictObject({
  policyVersion: z.literal("binary-routing-v1"),
  kind: z.enum(["ci-failure", "bug-fix"]),
});
export type BinaryWorkflowRouting = z.infer<typeof BinaryWorkflowRoutingSchema>;

export const PipelineClassificationEnvelopeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  binary: BinaryWorkflowClassificationSchema,
  routing: BinaryWorkflowRoutingSchema,
}).superRefine((envelope, context) => {
  const expected = envelope.binary.label === "ci_failure" ? "ci-failure" : "bug-fix";
  if (envelope.routing.kind !== expected) {
    context.addIssue({
      code: "custom",
      path: ["routing", "kind"],
      message: "Binary routing kind must match the unchanged classifier label.",
    });
  }
});
export type PipelineClassificationEnvelope = z.infer<typeof PipelineClassificationEnvelopeSchema>;

export function createPipelineClassificationEnvelope(
  binary: BinaryWorkflowClassification,
): PipelineClassificationEnvelope {
  const classification = BinaryWorkflowClassificationSchema.parse(binary);
  return PipelineClassificationEnvelopeSchema.parse({
    schemaVersion: 1,
    binary: classification,
    routing: {
      policyVersion: "binary-routing-v1",
      kind: classification.label === "ci_failure" ? "ci-failure" : "bug-fix",
    },
  });
}

function compatibilityEvidenceContract(
  workflow: "ci-failure" | "runtime-failure",
): EvidenceContract {
  return {
    schemaVersion: 1,
    workflow,
    requirements: workflow === "ci-failure"
      ? [{
          requirementId: "failure-signal",
          applicability: "always",
          failureScope: "workflow",
          sourceScope: "any-source",
          description: "The captured automated failure signal.",
        }]
      : [{
          requirementId: "failure-signal",
          applicability: "always",
          failureScope: "workflow",
          sourceScope: "any-source",
          description: "The captured product or runtime failure signal.",
        }, {
          requirementId: "causal-chain",
          applicability: "always",
          failureScope: "failure",
          sourceScope: "named-source",
          description: "The nested cause or causal chain for each failure.",
        }, {
          requirementId: "implicated-source",
          applicability: "when-referenced",
          failureScope: "failure",
          sourceScope: "named-source",
          description: "The source artifact named by each failure.",
        }],
  };
}

function compatibilityReasonCode(id: string): string {
  return id.length <= 96 ? id : id.slice(0, 96);
}

/**
 * Retains the binary classifier as the active payload while supplying the
 * legacy field required by the v4 preparation and optimization contracts.
 */
export function adaptBinaryWorkflowClassification(
  binary: BinaryWorkflowClassification,
): WorkflowClassification {
  const classification = BinaryWorkflowClassificationSchema.parse(binary);
  const workflow = classification.label === "ci_failure" ? "ci-failure" : "runtime-failure";
  const citations = classification.matchedFeatures.map((feature) => ({
    kind: feature.citation.kind,
    sourceId: feature.citation.sourceId,
    range: feature.citation.range,
    reasonCode: compatibilityReasonCode(feature.id),
  }));
  const reasonCodes = classification.matchedFeatures
    .slice(0, 16)
    .map(({ id }) => compatibilityReasonCode(id));
  const base = {
    schemaVersion: CLASSIFIER_SCHEMA_VERSION,
    classifierVersion: classification.classifierVersion,
    task: classification.inputBinding.taskHash === null
      ? { presence: "absent" as const, hash: null }
      : { presence: "present" as const, hash: classification.inputBinding.taskHash },
    taskHash: classification.inputBinding.taskHash,
    sourceBindings: classification.inputBinding.sourceBindings.map(({ id, hash }) => ({ sourceId: id, hash })),
    candidates: [workflow],
    reasonCodes: reasonCodes.length === 0 ? ["binary-classification"] : reasonCodes,
    citations: citations.length === 0
      ? [{ kind: "task" as const, sourceId: null, range: null, reasonCode: "binary-classification" }]
      : citations,
  };
  if (classification.ambiguous) {
    return WorkflowClassificationSchema.parse({
      ...base,
      status: "ambiguous",
      workflow: null,
      evidenceContract: null,
    });
  }
  return WorkflowClassificationSchema.parse({
    ...base,
    status: "classified",
    workflow,
    evidenceContract: compatibilityEvidenceContract(workflow),
  });
}

export interface WorkflowSourceInput { readonly id: string; readonly name: string; readonly content: string; readonly hash?: string; }
export interface WorkflowClassificationInput {
  readonly request: string | null;
  readonly sources: readonly WorkflowSourceInput[];
  readonly explicitIntent?: z.infer<typeof IntentSchema>;
}
export function workflowInputBinding(input: WorkflowClassificationInput): WorkflowInputBinding {
  return WorkflowInputBindingSchema.parse({
    taskHash: input.request === null ? null : hashText(TextSchema.parse(input.request)),
    sourceBindings: input.sources.map((source) => ({ id: IdentifierSchema.parse(source.id), hash: source.hash ?? hashText(TextSchema.parse(source.content)) })),
  });
}
