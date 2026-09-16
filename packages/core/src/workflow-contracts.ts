import { z } from "zod";
import {
  DescriptionSchema,
  HashSchema,
  IdentifierSchema,
  SourceRangeSchema,
  TextSchema,
} from "./source.js";
import { ArtifactTypeSchema } from "./contracts.js";
import { IntakeOutputSchema } from "./intake.js";

const BoundedReasonSchema = IdentifierSchema.max(96);
const NonnegativeIntegerSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const WorkflowKindSchema = z.enum(["unit-test-failure", "ci-failure", "runtime-failure"]);
export type WorkflowKind = z.infer<typeof WorkflowKindSchema>;

export const CLASSIFIER_SCHEMA_VERSION = 1 as const;
export const CLASSIFIER_VERSION = "workflow-rules-v1" as const;

export const WorkflowSourceBindingSchema = z.strictObject({
  sourceId: IdentifierSchema,
  hash: HashSchema,
});
export type WorkflowSourceBinding = z.infer<typeof WorkflowSourceBindingSchema>;

export const TaskBindingSchema = z.discriminatedUnion("presence", [
  z.strictObject({ presence: z.literal("present"), hash: HashSchema }),
  z.strictObject({ presence: z.literal("absent"), hash: z.null() }),
]);
export type TaskBinding = z.infer<typeof TaskBindingSchema>;

export const ClassificationCitationSchema = z.strictObject({
  kind: z.enum(["task", "source"]),
  sourceId: IdentifierSchema.nullable(),
  range: SourceRangeSchema.nullable(),
  reasonCode: BoundedReasonSchema,
}).superRefine((citation, context) => {
  if (citation.kind === "task") {
    if (citation.sourceId !== null || citation.range !== null) {
      context.addIssue({ code: "custom", path: ["kind"], message: "Task citations cannot bind to a source range." });
    }
  } else if (citation.sourceId === null || citation.range === null) {
    context.addIssue({ code: "custom", path: ["sourceId"], message: "Source citations require a source ID and range." });
  }
});
export type ClassificationCitation = z.infer<typeof ClassificationCitationSchema>;

export const ApplicabilityModeSchema = z.enum([
  "always",
  "when-referenced",
  "when-assertion-values-declared",
  "optional",
]);
export type ApplicabilityMode = z.infer<typeof ApplicabilityModeSchema>;

export const FailureScopeSchema = z.enum(["workflow", "source", "failure"]);
export const SourceScopeSchema = z.enum(["any-source", "named-source", "source-range"]);

export const EvidenceRequirementSchema = z.strictObject({
  requirementId: IdentifierSchema,
  applicability: ApplicabilityModeSchema,
  failureScope: FailureScopeSchema,
  sourceScope: SourceScopeSchema,
  description: DescriptionSchema,
}).superRefine((requirement, context) => {
  if (requirement.sourceScope === "source-range" && requirement.failureScope === "workflow") {
    context.addIssue({
      code: "custom",
      path: ["sourceScope"],
      message: "A source-range requirement must be scoped to a source or failure.",
    });
  }
});
export type EvidenceRequirement = z.infer<typeof EvidenceRequirementSchema>;

export const EvidenceContractSchema = z.strictObject({
  schemaVersion: z.literal(1),
  workflow: WorkflowKindSchema,
  requirements: z.array(EvidenceRequirementSchema).min(1).max(64),
}).superRefine((contract, context) => {
  const ids = contract.requirements.map(({ requirementId }) => requirementId);
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: "custom", path: ["requirements"], message: "Evidence requirement IDs must be unique." });
  }
});
export type EvidenceContract = z.infer<typeof EvidenceContractSchema>;

const ClassificationBase = {
  schemaVersion: z.literal(CLASSIFIER_SCHEMA_VERSION),
  classifierVersion: z.literal(CLASSIFIER_VERSION),
  task: TaskBindingSchema,
  taskHash: HashSchema.nullable(),
  sourceBindings: z.array(WorkflowSourceBindingSchema).max(32),
  candidates: z.array(WorkflowKindSchema).max(3),
  reasonCodes: z.array(BoundedReasonSchema).min(1).max(16),
  citations: z.array(ClassificationCitationSchema).max(64),
};

export const WorkflowClassificationSchema = z.discriminatedUnion("status", [
  z.strictObject({
    ...ClassificationBase,
    status: z.literal("classified"),
    workflow: WorkflowKindSchema,
    evidenceContract: EvidenceContractSchema,
  }),
  z.strictObject({
    ...ClassificationBase,
    status: z.literal("ambiguous"),
    workflow: z.null(),
    evidenceContract: z.null(),
  }),
  z.strictObject({
    ...ClassificationBase,
    status: z.literal("unsupported"),
    workflow: z.null(),
    evidenceContract: z.null(),
  }),
]).superRefine((classification, context) => {
  if ((classification.task.presence === "absent") !== (classification.taskHash === null)) {
    context.addIssue({ code: "custom", path: ["taskHash"], message: "Absent tasks must use a null task hash, and present tasks must use a hash." });
  }
  const sourceIds = classification.sourceBindings.map(({ sourceId }) => sourceId);
  if (new Set(sourceIds).size !== sourceIds.length) {
    context.addIssue({ code: "custom", path: ["sourceBindings"], message: "Source bindings must be unique." });
  }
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
  intake: IntakeOutputSchema,
  task: TextSchema.nullable(),
  sourceTypes: z.record(IdentifierSchema, ArtifactTypeSchema),
});
export type ClassificationInput = z.infer<typeof ClassificationInputSchema>;

export const ClassificationReasonSchema = z.strictObject({
  code: BoundedReasonSchema,
  description: DescriptionSchema,
  weight: NonnegativeIntegerSchema,
});
export type ClassificationReason = z.infer<typeof ClassificationReasonSchema>;
