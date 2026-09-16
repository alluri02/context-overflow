import { z } from "zod";
import { DescriptionSchema, HashSchema, IdentifierSchema, SourceRangeSchema, TextSchema, hashText } from "./source.js";

export const WorkflowLabelSchema = z.enum(["ci_failure", "bug_fix"]);
export type WorkflowLabel = z.infer<typeof WorkflowLabelSchema>;

export const WorkflowDecisionTypeSchema = z.enum(["explicit-rule", "score", "fallback"]);
export type WorkflowDecisionType = z.infer<typeof WorkflowDecisionTypeSchema>;

export const WorkflowFeatureSourceSchema = z.enum(["task", "source"]);
export type WorkflowFeatureSource = z.infer<typeof WorkflowFeatureSourceSchema>;

export const WorkflowFeatureSchema = z.strictObject({
  id: IdentifierSchema,
  source: WorkflowFeatureSourceSchema,
  contribution: z.number().int().min(-100).max(100),
  citation: z.strictObject({
    kind: z.enum(["task", "source"]),
    sourceId: IdentifierSchema.nullable(),
    range: SourceRangeSchema.nullable(),
  }),
});
export type WorkflowFeature = z.infer<typeof WorkflowFeatureSchema>;

export const WorkflowSourceBindingSchema = z.strictObject({
  id: IdentifierSchema,
  hash: HashSchema,
});
export type WorkflowSourceBinding = z.infer<typeof WorkflowSourceBindingSchema>;

export const WorkflowInputBindingSchema = z.strictObject({
  taskHash: HashSchema.nullable(),
  sourceBindings: z.array(WorkflowSourceBindingSchema).max(32),
});
export type WorkflowInputBinding = z.infer<typeof WorkflowInputBindingSchema>;

export const WorkflowClassificationSchema = z.strictObject({
  schemaVersion: z.literal(1),
  classifierVersion: z.literal("binary-workflow-rules-v1"),
  label: WorkflowLabelSchema,
  confidence: z.number().min(0).max(1),
  decisionType: WorkflowDecisionTypeSchema,
  ciScore: z.number().int().min(0).max(1000),
  bugFixScore: z.number().int().min(0).max(1000),
  matchedFeatures: z.array(WorkflowFeatureSchema).max(64),
  ambiguous: z.boolean(),
  reason: DescriptionSchema,
  inputBinding: WorkflowInputBindingSchema,
}).superRefine((classification, context) => {
  const seen = new Set<string>();
  classification.matchedFeatures.forEach((feature, index) => {
    if (seen.has(feature.id)) {
      context.addIssue({ code: "custom", path: ["matchedFeatures", index, "id"], message: "Workflow feature IDs must be unique." });
    }
    seen.add(feature.id);
    if (feature.citation.kind !== feature.source) {
      context.addIssue({ code: "custom", path: ["matchedFeatures", index, "citation", "kind"], message: "Feature citation kind must match its source." });
    }
    if (feature.source === "task" && (feature.citation.sourceId !== null || feature.citation.range !== null)) {
      context.addIssue({ code: "custom", path: ["matchedFeatures", index, "citation"], message: "Task features cannot cite a source artifact." });
    }
    if (feature.source === "source" && (feature.citation.sourceId === null || feature.citation.range === null)) {
      context.addIssue({ code: "custom", path: ["matchedFeatures", index, "citation"], message: "Source features require an artifact and range citation." });
    }
  });
  const sourceIds = new Set<string>();
  classification.inputBinding.sourceBindings.forEach((binding, index) => {
    if (sourceIds.has(binding.id)) {
      context.addIssue({ code: "custom", path: ["inputBinding", "sourceBindings", index, "id"], message: "Workflow source bindings must be unique." });
    }
    sourceIds.add(binding.id);
  });
  if (classification.decisionType === "fallback" && (!classification.ambiguous || classification.confidence >= 0.6)) {
    context.addIssue({ code: "custom", path: ["decisionType"], message: "Fallback classification must be ambiguous and have confidence below 0.6." });
  }
  if (classification.decisionType === "explicit-rule"
    && !classification.matchedFeatures.some((feature) => feature.source === "task")) {
    context.addIssue({ code: "custom", path: ["matchedFeatures"], message: "An explicit-rule classification must cite task evidence." });
  }
});
export type WorkflowClassification = z.infer<typeof WorkflowClassificationSchema>;

export interface WorkflowSourceInput {
  readonly id: string;
  readonly name: string;
  readonly content: string;
  readonly hash?: string;
}

export interface WorkflowClassificationInput {
  readonly request: string | null;
  readonly sources: readonly WorkflowSourceInput[];
}

export function workflowInputBinding(input: WorkflowClassificationInput): WorkflowInputBinding {
  return WorkflowInputBindingSchema.parse({
    taskHash: input.request === null ? null : hashText(TextSchema.parse(input.request)),
    sourceBindings: input.sources.map((source) => ({
      id: IdentifierSchema.parse(source.id),
      hash: source.hash ?? hashText(TextSchema.parse(source.content)),
    })),
  });
}