import { z } from "zod";
import {
  CqEvaluationSchema, CompressionMetadataSchema, FindingSchema, MissingFactsReportSchema,
  HashSchema, IdentifierSchema, PipelinePolicyIdentitySchema, RepetitionCandidatesSchema,
  SourceMatchesReportSchema, SufficiencyReportSchema,
} from "@context-overflow/core";

// Browser-facing schema module: do not import receipt/workflow implementations.
export const PipelineFactsSummarySchema = z.strictObject({
  assessment: z.strictObject({ handle: z.string(), digest: HashSchema, schemaVersion: z.literal(1) }),
  projection: z.strictObject({
    digest: HashSchema, schemaVersion: z.literal(1),
    kind: z.enum(["automatic-conversation", "configured-handoff", "manual"]),
    policyVersion: z.string().min(1),
  }),
  classification: z.strictObject({
    label: z.enum(["ci_failure", "bug_fix"]),
    routing: z.enum(["ci-failure", "bug-fix"]),
    classifierVersion: z.literal("binary-workflow-rules-v2"),
    confidence: z.number().min(0).max(1),
    decisionType: z.enum(["explicit-rule", "score", "fallback"]),
    ciScore: z.number().int().min(0).max(1000),
    bugFixScore: z.number().int().min(0).max(1000),
    matchedFeatures: z.array(z.strictObject({
      id: IdentifierSchema,
      contribution: z.number().int().min(-100).max(100),
    })).max(64),
    ambiguous: z.boolean(),
    reason: z.string().min(1),
  }),
  policy: PipelinePolicyIdentitySchema,
  legacySufficiency: z.strictObject({ source: z.literal("legacy-sufficiency-v1"), report: SufficiencyReportSchema }),
  verification: z.strictObject({
    source: z.literal("verification-placeholder-v1"), implementation: z.literal("passthrough-v1"),
    status: z.literal("not-implemented"), decision: z.literal("not-evaluated"), verificationScore: z.null(),
  }),
  cq: z.strictObject({
    evaluations: z.array(CqEvaluationSchema).length(8),
    findings: z.array(FindingSchema).max(256),
    compression: CompressionMetadataSchema,
    sourceMatches: SourceMatchesReportSchema,
    repetitionCandidates: RepetitionCandidatesSchema,
    missingFacts: MissingFactsReportSchema,
  }),
});