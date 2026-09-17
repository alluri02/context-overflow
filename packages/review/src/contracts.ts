import { z } from "zod";
import {
  DescriptionSchema, EvidenceIdSchema, HashSchema, IdentifierSchema, INTAKE_LIMITS,
  RetrievalHandleSchema, TextSchema,
} from "@context-overflow/core";
import { JOURNAL_LIMITS } from "@context-overflow/retrieval";

export const REVIEW_LIMITS = Object.freeze({
  defaultPageSize: 25,
  maxPageSize: 100,
  defaultTextSize: 8_192,
  maxTextSize: 16_384,
  maxRequestBytes: 8_192,
  maxResponseBytes: 256 * 1024,
});

const RevisionSchema = z.number().int().min(1).max(JOURNAL_LIMITS.maxEntries);
const PreparationVersionSchema = z.strictObject({
  revision: z.number().int().min(0).max(JOURNAL_LIMITS.maxEntries),
  digest: HashSchema.nullable(),
}).refine((value) => (value.revision === 0) === (value.digest === null), "Invalid preparation epoch.");

export const ReviewSubjectSchema = z.strictObject({
  packageDigest: HashSchema,
  payloadDigest: HashSchema,
  anchorPreparation: PreparationVersionSchema,
  casePreparation: PreparationVersionSchema,
});

const LegacyReviewBindingSchema = z.strictObject({
  anchorCaseHandle: RetrievalHandleSchema,
  caseHandle: RetrievalHandleSchema,
  generation: z.uuid(),
  revision: RevisionSchema,
  ...ReviewSubjectSchema.shape,
});

const LegacyPipelineClassificationIdentitySchema = z.strictObject({
  workflow: z.enum(["unit-test-failure", "ci-failure", "runtime-failure"]).nullable(),
  classifierVersion: IdentifierSchema,
});

const BinaryPipelineClassificationIdentitySchema = z.strictObject({
  label: z.enum(["ci_failure", "bug_fix"]),
  routing: z.enum(["ci-failure", "bug-fix"]),
  classifierVersion: z.literal("binary-workflow-rules-v2"),
}).superRefine((classification, context) => {
  const expected = classification.label === "ci_failure" ? "ci-failure" : "bug-fix";
  if (classification.routing !== expected) {
    context.addIssue({ code: "custom", path: ["routing"], message: "Binary classification routing must match its label." });
  }
});

const PipelineIdentityV2Schema = z.strictObject({
  assessment: z.strictObject({ handle: RetrievalHandleSchema, digest: HashSchema, schemaVersion: z.literal(1) }),
  projection: z.strictObject({ digest: HashSchema, schemaVersion: z.literal(1), kind: z.enum(["automatic-conversation", "configured-handoff", "manual"]) }),
  task: HashSchema.nullable(),
  sources: z.array(z.strictObject({ sourceId: IdentifierSchema, hash: HashSchema })).max(32),
  classification: z.union([
    LegacyPipelineClassificationIdentitySchema,
    BinaryPipelineClassificationIdentitySchema,
  ]),
  policy: z.strictObject({ classifierVersion: IdentifierSchema, analysisVersion: IdentifierSchema, reductionPolicyVersion: IdentifierSchema }),
});

const PipelineReviewBindingV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  anchorCaseHandle: RetrievalHandleSchema,
  caseHandle: RetrievalHandleSchema,
  generation: z.uuid(),
  revision: RevisionSchema,
  ...ReviewSubjectSchema.shape,
  pipeline: PipelineIdentityV2Schema,
});

const EvidenceCoverageSidecarIdentitySchema = z.strictObject({
  handle: RetrievalHandleSchema,
  digest: HashSchema,
  schemaVersion: z.literal(2),
  deliveryDigest: HashSchema,
});

const PipelineIdentityV3Schema = PipelineIdentityV2Schema.extend({
  evidenceCoverage: EvidenceCoverageSidecarIdentitySchema,
});

export const PipelineReviewBindingSchema = z.strictObject({
  schemaVersion: z.literal(3),
  anchorCaseHandle: RetrievalHandleSchema,
  caseHandle: RetrievalHandleSchema,
  generation: z.uuid(),
  revision: RevisionSchema,
  ...ReviewSubjectSchema.shape,
  pipeline: PipelineIdentityV3Schema,
});

export const ReviewBindingSchema = z.union([
  LegacyReviewBindingSchema,
  PipelineReviewBindingV2Schema,
  PipelineReviewBindingSchema,
]);
export type ReviewBinding = z.infer<typeof ReviewBindingSchema>;
export type ReviewSubject = z.infer<typeof ReviewSubjectSchema>;

export const DecisionSchema = z.strictObject({
  id: z.uuid(),
  issuedAt: z.iso.datetime(),
  reviewedRevision: RevisionSchema,
});
export type UserDecision = z.infer<typeof DecisionSchema>;

const LegacyReviewStateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  anchorCaseHandle: RetrievalHandleSchema,
  caseHandle: RetrievalHandleSchema,
  revision: RevisionSchema,
  generation: z.uuid(),
  status: z.enum(["pending", "approved", "rejected", "invalidated"]),
  reason: z.enum(["opened", "restoring", "reprepared", "evidence-added", "approved", "rejected", "revoked", "validation-failed"]),
  subject: ReviewSubjectSchema.nullable(),
  decision: DecisionSchema.nullable(),
}).superRefine((state, context) => {
  if ((state.status === "invalidated") !== (state.subject === null)
    || (state.status === "approved") !== (state.decision !== null)
    || (state.decision !== null && state.decision.reviewedRevision !== state.revision - 2)) {
    context.addIssue({ code: "custom", message: "Inconsistent review status, subject or decision revision." });
  }
});

const PipelineReviewStateV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  anchorCaseHandle: RetrievalHandleSchema,
  caseHandle: RetrievalHandleSchema,
  revision: RevisionSchema,
  generation: z.uuid(),
  status: z.enum(["pending", "approved", "rejected", "invalidated"]),
  reason: z.enum(["opened", "restoring", "reprepared", "evidence-added", "approved", "rejected", "revoked", "validation-failed"]),
  subject: ReviewSubjectSchema.nullable(),
  decision: DecisionSchema.nullable(),
  pipeline: PipelineIdentityV2Schema.nullable(),
}).superRefine((state, context) => {
  if ((state.status === "invalidated") !== (state.subject === null)
    || (state.status === "approved") !== (state.decision !== null)
    || (state.decision !== null && state.decision.reviewedRevision !== state.revision - 2)) {
    context.addIssue({ code: "custom", message: "Inconsistent pipeline review status, subject or decision revision." });
  }
  if (state.status === "pending" && state.pipeline === null) {
    context.addIssue({ code: "custom", path: ["pipeline"], message: "A v2 pending review requires pipeline metadata or explicit migration handling." });
  }
});

export const PipelineReviewStateSchema = z.strictObject({
  schemaVersion: z.literal(3),
  anchorCaseHandle: RetrievalHandleSchema,
  caseHandle: RetrievalHandleSchema,
  revision: RevisionSchema,
  generation: z.uuid(),
  status: z.enum(["pending", "approved", "rejected", "invalidated"]),
  reason: z.enum(["opened", "restoring", "reprepared", "evidence-added", "approved", "rejected", "revoked", "validation-failed"]),
  subject: ReviewSubjectSchema.nullable(),
  decision: DecisionSchema.nullable(),
  pipeline: PipelineIdentityV3Schema.nullable(),
}).superRefine((state, context) => {
  if ((state.status === "invalidated") !== (state.subject === null)
    || (state.status === "approved") !== (state.decision !== null)
    || (state.decision !== null && state.decision.reviewedRevision !== state.revision - 2)) {
    context.addIssue({ code: "custom", message: "Inconsistent pipeline review status, subject or decision revision." });
  }
  if (state.status === "pending" && state.pipeline === null) {
    context.addIssue({ code: "custom", path: ["pipeline"], message: "A v3 pending review requires pipeline and Evidence Coverage metadata." });
  }
});

export const ReviewStateSchema = z.union([
  LegacyReviewStateSchema,
  PipelineReviewStateV2Schema,
  PipelineReviewStateSchema,
]);
export type ReviewState = z.infer<typeof ReviewStateSchema>;
export type PipelineIdentity = z.infer<typeof PipelineIdentityV3Schema>;

export const AddedEvidenceSchema = z.strictObject({
  id: IdentifierSchema,
  name: DescriptionSchema.max(512),
  content: TextSchema.refine(
    (content) => Buffer.byteLength(content, "utf8") > 0
      && Buffer.byteLength(content, "utf8") <= INTAKE_LIMITS.maxSourceBytes,
    "Evidence must be nonempty UTF-8 text no larger than 1 MiB.",
  ),
});
export type AddedEvidence = z.infer<typeof AddedEvidenceSchema>;

export const ReviewSectionSchema = z.enum(["evidence", "transformations", "warnings", "mappings", "retrieval", "restorations"]);
export type ReviewSection = z.infer<typeof ReviewSectionSchema>;
export const PageRequestSchema = z.strictObject({
  section: ReviewSectionSchema,
  offset: z.number().int().min(0).max(65_536),
  limit: z.number().int().min(1).max(REVIEW_LIMITS.maxPageSize),
  sourceId: IdentifierSchema.optional(),
});
export type PageRequest = z.infer<typeof PageRequestSchema>;

export const TextRequestSchema = z.strictObject({
  view: z.enum(["original", "prepared", "omission", "evidence"]),
  sourceId: IdentifierSchema.optional(),
  transformationId: IdentifierSchema.optional(),
  evidenceId: z.string().min(1).max(512).optional(),
  offset: z.number().int().min(0).max(8 * 1024 * 1024),
  limit: z.number().int().min(2).max(REVIEW_LIMITS.maxTextSize),
});
export type TextRequest = z.infer<typeof TextRequestSchema>;

export const ReviewRetrievalTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("handle"), handle: RetrievalHandleSchema }),
  z.strictObject({ kind: z.literal("evidence"), evidenceId: EvidenceIdSchema.max(512) }),
  z.strictObject({ kind: z.literal("omission"), transformationId: IdentifierSchema }),
]);
export type ReviewRetrievalTarget = z.infer<typeof ReviewRetrievalTargetSchema>;

export class ReviewError extends Error {
  override readonly name = "ReviewError";
  readonly code: "missing-review" | "stale-review" | "invalid-review" | "unsafe-readiness" | "not-approved" | "invalid-request";
  constructor(code: ReviewError["code"], message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}
