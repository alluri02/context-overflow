import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  INTAKE_LIMITS, IntakeOutputSchema, RetrievalHandleSchema, SourceError, countTokens,
  createArtifact, decodeUtf8, hashText, utf8EstimateTokenizer,
} from "@context-overflow/core";
import { classifyArtifact } from "@context-overflow/classifiers";
import { loadPreparedContext, prepareContext, reprepareContext, restoreOmission } from "@context-overflow/reducer";
import type { ValidatedPreparation } from "@context-overflow/reducer";
import type { JournalHead, JournalVersion, ReviewStore } from "@context-overflow/retrieval";
import { AddedEvidenceSchema, ReviewBindingSchema, ReviewError, ReviewStateSchema } from "./contracts.js";
import type { AddedEvidence, ReviewBinding, ReviewState, ReviewSubject } from "./contracts.js";

// One active review per trusted store. A second CLI/server supersedes the first,
// even when it opens a restored case under a different anchor.
export const REVIEW_JOURNAL_HANDLE = `blob:${hashText("context-overflow:active-local-review:v1")}`;

interface StoredReview {
  state: ReviewState;
  head: JournalHead;
}
export interface ValidatedReview extends StoredReview {
  binding: ReviewBinding;
  preparation: ValidatedPreparation;
}

function version(head: JournalHead | null): JournalVersion {
  return { revision: head?.revision ?? 0, digest: head?.digest ?? null };
}

function stale(): ReviewError {
  return new ReviewError("stale-review", "The review, package or preparation changed. Reopen the review, inspect the current content and make a fresh explicit decision.");
}

export async function readStoredReview(store: ReviewStore): Promise<StoredReview | null> {
  const head = await store.readJournal("review", REVIEW_JOURNAL_HANDLE);
  if (head === null) {
    return null;
  }
  let input: unknown;
  try {
    input = JSON.parse(decodeUtf8(head.bytes));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof SourceError) {
      throw new ReviewError("invalid-review", "The review journal is not complete UTF-8 JSON; no older decision will be used.", { cause: error });
    }
    throw error;
  }
  const result = ReviewStateSchema.safeParse(input);
  if (!result.success || result.data.revision !== head.revision
    || !Buffer.from(JSON.stringify(result.data)).equals(head.bytes)) {
    throw new ReviewError("invalid-review", "The review journal has an invalid identity, revision, contract or encoding. No approval was accepted.");
  }
  return { state: result.data, head };
}

export async function writeReview(store: ReviewStore, previous: StoredReview | null, input: ReviewState): Promise<StoredReview> {
  const state = ReviewStateSchema.parse(input);
  if (state.revision !== (previous?.state.revision ?? 0) + 1) {
    throw new ReviewError("invalid-review", "A review change must advance exactly one durable revision.");
  }
  const bytes = Buffer.from(JSON.stringify(state));
  const head = await store.appendJournal("review", REVIEW_JOURNAL_HANDLE, version(previous?.head ?? null), bytes);
  return { state, head };
}

function invalidated(previous: ReviewState, reason: ReviewState["reason"]): ReviewState {
  return {
    ...previous,
    revision: previous.revision + 1,
    generation: randomUUID(),
    status: "invalidated",
    reason,
    subject: null,
    decision: null,
  };
}

async function subjectFor(store: ReviewStore, anchor: string, result: ValidatedPreparation): Promise<ReviewSubject> {
  return {
    packageDigest: hashText(JSON.stringify(result.document)),
    payloadDigest: hashText(result.document.context.preparedText),
    anchorPreparation: version(await store.readJournal("preparation", anchor)),
    casePreparation: version(await store.readJournal("preparation", result.caseHandle)),
  };
}

export function bindingFor(state: ReviewState): ReviewBinding {
  if (state.subject === null) {
    throw stale();
  }
  return ReviewBindingSchema.parse({
    anchorCaseHandle: state.anchorCaseHandle, caseHandle: state.caseHandle,
    generation: state.generation, revision: state.revision, ...state.subject,
  });
}

export async function assertCurrent(store: ReviewStore, review: StoredReview): Promise<void> {
  if (review.state.subject !== null
    && (!isDeepStrictEqual(review.state.subject.anchorPreparation, version(await store.readJournal("preparation", review.state.anchorCaseHandle)))
      || !isDeepStrictEqual(review.state.subject.casePreparation, version(await store.readJournal("preparation", review.state.caseHandle))))) {
    throw stale();
  }
  const current = await store.readJournal("review", REVIEW_JOURNAL_HANDLE);
  if (current?.revision !== review.head.revision || current.digest !== review.head.digest) {
    throw stale();
  }
}

async function readBoundReview(store: ReviewStore, expectedAnchor: string, expectedBinding?: ReviewBinding) {
  if (!RetrievalHandleSchema.safeParse(expectedAnchor).success) {
    throw new ReviewError("invalid-request", "Supply the independently saved review anchor case handle, not a package-selected root.");
  }
  const stored = await readStoredReview(store);
  if (stored === null) {
    throw new ReviewError("missing-review", "No review is active. Start a local preview or run review start for the independently selected case.");
  }
  const { state } = stored;
  if (state.anchorCaseHandle !== expectedAnchor || state.status === "invalidated") {
    throw stale();
  }
  const binding = bindingFor(state);
  if (expectedBinding !== undefined && !isDeepStrictEqual(ReviewBindingSchema.parse(expectedBinding), binding)) {
    throw stale();
  }
  return { ...stored, binding };
}

export async function readReviewBinding(store: ReviewStore, expectedAnchor: string): Promise<ReviewBinding> {
  return (await readBoundReview(store, expectedAnchor)).binding;
}

export async function loadReview(store: ReviewStore, expectedAnchor: string, expectedBinding?: ReviewBinding): Promise<ValidatedReview> {
  const stored = await readBoundReview(store, expectedAnchor, expectedBinding);
  const { state } = stored;
  const preparation = await loadPreparedContext(store, state.caseHandle);
  const actual = await subjectFor(store, expectedAnchor, preparation);
  if (!isDeepStrictEqual(actual, state.subject)) {
    throw stale();
  }
  await assertCurrent(store, stored);
  return { ...stored, preparation };
}

export async function beginReviewChange(store: ReviewStore, expectedAnchor: string, binding: ReviewBinding, reason: ReviewState["reason"]) {
  const previous = await readBoundReview(store, expectedAnchor, binding);
  const next = invalidated(previous.state, reason);
  if (reason === "approved" || reason === "rejected" || reason === "revoked") {
    next.generation = previous.state.generation;
  }
  // This CAS precedes all package/blob reads: a failed explicit change must not
  // leave an old approval usable after a transient storage failure recovers.
  const changing = await writeReview(store, previous, next);
  return { previous, changing };
}

export async function validateReviewChange(store: ReviewStore, previous: StoredReview, changing: StoredReview): Promise<ValidatedPreparation> {
  const preparation = await loadPreparedContext(store, previous.state.caseHandle);
  const actual = await subjectFor(store, previous.state.anchorCaseHandle, preparation);
  if (!isDeepStrictEqual(actual, previous.state.subject)) {
    throw stale();
  }
  await assertCurrent(store, changing);
  return preparation;
}

export async function startReview(store: ReviewStore, expectedAnchor: string): Promise<ValidatedReview> {
  if (!RetrievalHandleSchema.safeParse(expectedAnchor).success) {
    throw new ReviewError("invalid-request", "Starting a review requires an independently selected case handle.");
  }
  const previous = await readStoredReview(store);
  const caseHandle = previous?.state.anchorCaseHandle === expectedAnchor ? previous.state.caseHandle : expectedAnchor;
  const opening = await writeReview(store, previous, {
    schemaVersion: 1, anchorCaseHandle: expectedAnchor, caseHandle,
    revision: (previous?.state.revision ?? 0) + 1,
    generation: randomUUID(), status: "invalidated", reason: "opened", subject: null, decision: null,
  });
  const result = await loadPreparedContext(store, caseHandle);
  const subject = await subjectFor(store, expectedAnchor, result);
  const pending = await writeReview(store, opening, {
    ...opening.state, revision: opening.state.revision + 1, status: "pending", subject,
  });
  return loadReview(store, expectedAnchor, bindingFor(pending.state));
}

export async function restoreReview(store: ReviewStore, expectedAnchor: string, binding: ReviewBinding, transformationId: string): Promise<ValidatedReview> {
  const { previous, changing } = await beginReviewChange(store, expectedAnchor, binding, "restoring");
  const preparation = await validateReviewChange(store, previous, changing);
  if (!preparation.document.mappings.some((mapping) => mapping.kind === "omitted" && mapping.transformationId === transformationId)) {
    throw new ReviewError("invalid-request", "Select an exact omission transformation in the displayed revision, not a shared blob handle.");
  }
  const result = await restoreOmission(store, previous.state.caseHandle, transformationId);
  const subject = await subjectFor(store, expectedAnchor, result);
  const pending = await writeReview(store, changing, {
    ...changing.state, caseHandle: result.caseHandle, revision: changing.state.revision + 1,
    status: "pending", subject,
  });
  return loadReview(store, expectedAnchor, bindingFor(pending.state));
}

export async function reprepareReview(store: ReviewStore, expectedAnchor: string, binding: ReviewBinding): Promise<ValidatedReview> {
  const { previous, changing } = await beginReviewChange(store, expectedAnchor, binding, "reprepared");
  await validateReviewChange(store, previous, changing);
  const result = await reprepareContext(store, previous.state.caseHandle);
  const subject = await subjectFor(store, expectedAnchor, result);
  const pending = await writeReview(store, changing, {
    ...changing.state, revision: changing.state.revision + 1, status: "pending", subject,
  });
  return loadReview(store, expectedAnchor, bindingFor(pending.state));
}

function intakeWithEvidence(preparation: ValidatedPreparation, input: AddedEvidence) {
  const evidence = AddedEvidenceSchema.parse(input);
  const current = preparation.root.intake;
  if (current.sources.some(({ artifact }) => artifact.id === evidence.id)) {
    throw new ReviewError("invalid-request", `Source ID "${evidence.id}" already belongs to this review. Choose a distinct ID.`);
  }
  if (current.sources.length >= INTAKE_LIMITS.maxSources) {
    throw new ReviewError("invalid-request", `This review already contains the maximum of ${INTAKE_LIMITS.maxSources} sources.`);
  }
  const classification = classifyArtifact(evidence.content);
  const artifact = createArtifact({
    id: evidence.id,
    name: evidence.name,
    type: classification.type,
    content: evidence.content,
    timestamp: null,
    metadata: { origin: "local-review-upload", fileName: evidence.name },
  });
  const totalBytes = current.sources.reduce((sum, source) => sum + source.artifact.byteLength, 0) + artifact.byteLength;
  if (totalBytes > INTAKE_LIMITS.maxTotalBytes) {
    throw new ReviewError("invalid-request", "Adding this file would exceed the 4 MiB combined source limit.");
  }
  return IntakeOutputSchema.parse({
    ...current,
    sources: [
      ...current.sources,
      { artifact, classification, tokenCount: countTokens(evidence.content, utf8EstimateTokenizer) },
    ],
  });
}

export async function addEvidenceReview(
  store: ReviewStore,
  expectedAnchor: string,
  binding: ReviewBinding,
  input: AddedEvidence,
): Promise<ValidatedReview> {
  const candidate = await loadReview(store, expectedAnchor, binding);
  intakeWithEvidence(candidate.preparation, input);
  const { previous, changing } = await beginReviewChange(store, expectedAnchor, binding, "evidence-added");
  const preparation = await validateReviewChange(store, previous, changing);
  const result = await prepareContext(intakeWithEvidence(preparation, input), store, preparation.root.options);
  const subject = await subjectFor(store, expectedAnchor, result);
  const pending = await writeReview(store, changing, {
    ...changing.state,
    caseHandle: result.caseHandle,
    revision: changing.state.revision + 1,
    status: "pending",
    subject,
  });
  return loadReview(store, expectedAnchor, bindingFor(pending.state));
}

export async function revokeReview(store: ReviewStore, expectedAnchor: string, binding: ReviewBinding): Promise<void> {
  await beginReviewChange(store, expectedAnchor, binding, "revoked");
}

export async function consumeApprovedReview(store: ReviewStore, expectedAnchor: string, expectedBinding: ReviewBinding, decisionId: string) {
  const review = await loadReview(store, expectedAnchor, expectedBinding);
  if (review.state.status !== "approved" || review.state.decision?.id !== decisionId
    || review.preparation.document.context.readiness.status !== "ready") {
    throw new ReviewError("not-approved", "There is no current user-issued approval for this exact review and payload. Nothing was handed off.");
  }
  const subject = await subjectFor(store, expectedAnchor, review.preparation);
  if (!isDeepStrictEqual(subject, review.state.subject)) {
    throw stale();
  }
  await assertCurrent(store, review);
  const binding = Object.freeze({
    ...review.binding,
    anchorPreparation: Object.freeze({ ...review.binding.anchorPreparation }),
    casePreparation: Object.freeze({ ...review.binding.casePreparation }),
  });
  return Object.freeze({
    integrity: "validated" as const,
    approval: Object.freeze({ ...review.state.decision, binding }),
    caseHandle: review.state.caseHandle,
    preparedText: review.preparation.document.context.preparedText,
  });
}
