import { decodeUtf8, hashBytes, PipelineAssessmentSchema, PREPARATION_LIMITS } from "@context-overflow/core";
import type { PipelineAssessment } from "@context-overflow/core";
import type { JournalVersion, ReviewStore } from "@context-overflow/retrieval";
import { ReviewError, PipelineReviewStateSchema } from "./contracts.js";
import { REVIEW_JOURNAL_HANDLE } from "./workflow.js";

export type ContextPipelineAssessment = PipelineAssessment;
export type { AssessmentBody, PipelineAssessment } from "@context-overflow/core";
export const PIPELINE_ASSESSMENT_MAX_BYTES = PREPARATION_LIMITS.maxRootBytes;

function assessmentBytes(assessment: PipelineAssessment): Uint8Array {
  const body = PipelineAssessmentSchema.shape.body.parse(assessment.body);
  const digest = hashBytes(Buffer.from(JSON.stringify(body), "utf8"));
  if (assessment.digest !== digest) {
    throw new ReviewError("invalid-review", "Pipeline assessment digest does not match its digest-free body.");
  }
  const bytes = Buffer.from(JSON.stringify({ body, digest: assessment.digest }), "utf8");
  if (bytes.byteLength > PIPELINE_ASSESSMENT_MAX_BYTES) {
    throw new ReviewError("invalid-review", "Pipeline assessment exceeds the bounded local record size.");
  }
  return bytes;
}

export function sealPipelineAssessment(body: PipelineAssessment["body"]): PipelineAssessment {
  const parsed = PipelineAssessmentSchema.shape.body.parse(body);
  const digest = hashBytes(Buffer.from(JSON.stringify(parsed), "utf8"));
  return PipelineAssessmentSchema.parse({ body: parsed, digest });
}

export async function putPipelineAssessment(store: ReviewStore, assessment: PipelineAssessment): Promise<string> {
  const handle = await store.putBlob(assessmentBytes(assessment));
  if (!/^blob:sha256:[0-9a-f]{64}$/.test(handle)) {
    throw new ReviewError("invalid-review", "The content store returned an invalid assessment handle.");
  }
  return handle;
}

export async function getPipelineAssessment(store: ReviewStore, handle: string): Promise<PipelineAssessment> {
  const bytes = await store.getBlob(handle);
  if (bytes.byteLength > PIPELINE_ASSESSMENT_MAX_BYTES || `blob:${hashBytes(bytes)}` !== handle) {
    throw new ReviewError("invalid-review", "The stored pipeline assessment is missing, oversized or tampered.");
  }
  let value: unknown;
  try {
    value = JSON.parse(decodeUtf8(bytes));
  } catch (error) {
    throw new ReviewError("invalid-review", "The stored pipeline assessment is not complete JSON.", { cause: error });
  }
  const parsed = PipelineAssessmentSchema.safeParse(value);
  if (!parsed.success) {
    throw new ReviewError("invalid-review", "The stored pipeline assessment has an unsupported or invalid schema.", { cause: parsed.error });
  }
  assessmentBytes(parsed.data);
  return parsed.data;
}

export async function publishPipelineReviewReference(
  store: ReviewStore,
  previous: JournalVersion,
  state: unknown,
): Promise<void> {
  const parsed = PipelineReviewStateSchema.safeParse(state);
  if (!parsed.success || parsed.data.pipeline === null) {
    throw new ReviewError("invalid-review", "Pipeline review publication was rejected before the journal CAS.");
  }
  await getPipelineAssessment(store, parsed.data.pipeline.assessment.handle);
  await store.appendJournal("review", REVIEW_JOURNAL_HANDLE, previous, Buffer.from(JSON.stringify(parsed.data), "utf8"));
}
