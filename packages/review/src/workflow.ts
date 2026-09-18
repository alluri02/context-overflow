import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  INTAKE_LIMITS, IntakeOutputSchema, RetrievalHandleSchema, SourceError, countTokens,
  adaptBinaryWorkflowClassification, createArtifact, decodeUtf8, hashText, utf8EstimateTokenizer,
  type AuthorizedSourceComparison,
} from "@context-overflow/core";
import { classifyArtifact, classifyWorkflow } from "@context-overflow/classifiers";
import {
  loadPreparedContext,
  prepareContext,
  preparePipelineMutation,
  reprepareContext,
  restoreOmission,
} from "@context-overflow/reducer";
import type { ValidatedPreparation } from "@context-overflow/reducer";
import type { JournalHead, JournalVersion, ReviewStore } from "@context-overflow/retrieval";
import { AddedEvidenceSchema, ReviewBindingSchema, ReviewError, ReviewStateSchema } from "./contracts.js";
import type { AddedEvidence, ReviewBinding, ReviewState, ReviewSubject } from "./contracts.js";
import {
  BINARY_PIPELINE_POLICY,
  createReviewPipelineDependencies,
} from "./pipeline-composition.js";
import { runContextPipeline } from "./context-pipeline.js";
import type { ContextPipelineProjectionFactory } from "./context-pipeline.js";
import { getPipelineAssessment, putPipelineAssessment, publishPipelineReviewReference } from "./pipeline-assessment.js";
import type { PipelineAssessment } from "@context-overflow/core";
import {
  createEvidenceCoverageRecord,
  getEvidenceCoverageRecord,
  putEvidenceCoverageRecord,
  type EvidenceCoverageRecord,
  type EvidenceCoverageV2Ports,
} from "./evidence-coverage-v2/index.js";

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
  pipeline?: PipelineAssessment;
  evidenceCoverage?: EvidenceCoverageRecord;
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
  const next: ReviewState = {
    ...previous,
    revision: previous.revision + 1,
    generation: randomUUID(),
    status: "invalidated",
    reason,
    subject: null,
    decision: null,
  };
  if (next.schemaVersion === 2 || next.schemaVersion === 3) {
    next.pipeline = null;
  }
  return next;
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
  const binding = state.schemaVersion === 3 && state.pipeline !== null
    ? {
        schemaVersion: 3 as const,
        anchorCaseHandle: state.anchorCaseHandle, caseHandle: state.caseHandle,
        generation: state.generation, revision: state.revision, ...state.subject,
        pipeline: state.pipeline,
      }
    : state.schemaVersion === 2 && state.pipeline !== null
      ? {
          schemaVersion: 2 as const,
          anchorCaseHandle: state.anchorCaseHandle, caseHandle: state.caseHandle,
          generation: state.generation, revision: state.revision, ...state.subject,
          pipeline: state.pipeline,
        }
    : {
        anchorCaseHandle: state.anchorCaseHandle, caseHandle: state.caseHandle,
        generation: state.generation, revision: state.revision, ...state.subject,
      };
  return ReviewBindingSchema.parse(binding);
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
  if ((state.schemaVersion !== 2 && state.schemaVersion !== 3) || state.pipeline === null) {
    return { ...stored, preparation };
  }
  const pipeline = await getPipelineAssessment(store, state.pipeline.assessment.handle);
  if (pipeline.digest !== state.pipeline.assessment.digest
    || pipeline.body.preparation.caseHandle !== state.caseHandle
    || pipeline.body.projection.textHash !== state.pipeline.projection.digest
    || pipeline.body.projection.kind !== state.pipeline.projection.kind) {
    throw new ReviewError("invalid-review", "The pipeline assessment no longer matches the current review binding.");
  }
  if (state.schemaVersion === 2) {
    return { ...stored, preparation, pipeline };
  }
  const subject = state.subject;
  if (subject === null) {
    throw stale();
  }
  const evidenceCoverage = await getEvidenceCoverageRecord(
    store,
    state.pipeline.evidenceCoverage.handle,
  );
  if (evidenceCoverage.digest !== state.pipeline.evidenceCoverage.digest
    || evidenceCoverage.body.assessmentDigest !== pipeline.digest
    || evidenceCoverage.body.caseHandle !== preparation.caseHandle
    || evidenceCoverage.body.preparedTextHash !== subject.payloadDigest
    || evidenceCoverage.body.preparationRevision !== subject.casePreparation.revision
    || evidenceCoverage.body.preparationDigest !== subject.casePreparation.digest
    || evidenceCoverage.body.deliveryDigest !== state.pipeline.evidenceCoverage.deliveryDigest) {
    throw new ReviewError(
      "invalid-review",
      "The Evidence Coverage sidecar no longer matches the assessment, preparation, or delivery binding.",
    );
  }
  return { ...stored, preparation, pipeline, evidenceCoverage };
}

export async function publishPipelineReview(
  store: ReviewStore,
  assessment: PipelineAssessment,
  signal?: AbortSignal,
  anchorCaseHandle?: string,
  evidenceCoveragePorts?: EvidenceCoverageV2Ports,
): Promise<ValidatedReview> {
  const anchor = anchorCaseHandle ?? assessment.body.preparation.caseHandle;
  const previous = await readStoredReview(store);
  signal?.throwIfAborted();

  // Revoke the previous visible decision before any new assessment content is
  // exposed. If a later write fails, the journal remains invalidated rather
  // than falling back to an older successful review.
  const changing = previous === null
    ? null
    : await writeReview(store, previous, invalidated(previous.state, "opened"));
  signal?.throwIfAborted();

  return publishPipelineAssessment(
    store,
    assessment,
    anchor,
    changing,
    "opened",
    signal,
    evidenceCoveragePorts,
  );
}

function pipelineIdentityFor(
  assessmentHandle: string,
  assessment: PipelineAssessment,
  evidenceCoverageHandle: string,
  evidenceCoverage: EvidenceCoverageRecord,
) {
  const envelope = assessment.body.classificationEnvelope;
  if (envelope === undefined) {
    throw new ReviewError("invalid-review", "A pipeline review requires the binary classification envelope.");
  }
  return {
    assessment: { handle: assessmentHandle, digest: assessment.digest, schemaVersion: 1 as const },
    projection: {
      digest: assessment.body.projection.textHash,
      schemaVersion: 1 as const,
      kind: assessment.body.projection.kind,
    },
    task: assessment.body.task.hash,
    sources: assessment.body.sources,
    classification: {
      label: envelope.binary.label,
      routing: envelope.routing.kind,
      classifierVersion: envelope.binary.classifierVersion,
    },
    policy: {
      classifierVersion: assessment.body.policy.classifierVersion,
      analysisVersion: assessment.body.policy.analysisVersion,
      reductionPolicyVersion: assessment.body.policy.reductionPolicy.version,
    },
    evidenceCoverage: {
      handle: evidenceCoverageHandle,
      digest: evidenceCoverage.digest,
      schemaVersion: 2 as const,
      deliveryDigest: evidenceCoverage.body.deliveryDigest,
    },
  } as const;
}

async function publishPipelineAssessment(
  store: ReviewStore,
  assessment: PipelineAssessment,
  anchor: string,
  changing: StoredReview | null,
  reason: ReviewState["reason"],
  signal?: AbortSignal,
  evidenceCoveragePorts?: EvidenceCoverageV2Ports,
): Promise<ValidatedReview> {
  const assessmentHandle = await putPipelineAssessment(store, assessment);
  signal?.throwIfAborted();
  const preparation = await loadPreparedContext(store, assessment.body.preparation.caseHandle);
  const subject = await subjectFor(store, anchor, preparation);
  const evidenceCoverage = await createEvidenceCoverageRecord({
    store,
    assessment,
    preparation,
    ...(evidenceCoveragePorts === undefined ? {} : { ports: evidenceCoveragePorts }),
    ...(signal === undefined ? {} : { signal }),
  });
  const evidenceCoverageHandle = await putEvidenceCoverageRecord(store, evidenceCoverage);
  const state: Extract<ReviewState, { schemaVersion: 3 }> = {
    schemaVersion: 3,
    anchorCaseHandle: anchor,
    caseHandle: assessment.body.preparation.caseHandle,
    revision: (changing?.state.revision ?? 0) + 1,
    generation: randomUUID(),
    status: "pending",
    reason,
    subject,
    decision: null,
    pipeline: pipelineIdentityFor(
      assessmentHandle,
      assessment,
      evidenceCoverageHandle,
      evidenceCoverage,
    ),
  };
  signal?.throwIfAborted();
  await publishPipelineReviewReference(store, version(changing?.head ?? null), state);
  return loadReview(store, anchor, bindingFor(state));
}

export async function publishPipelineMutationReview(
  store: ReviewStore,
  assessment: PipelineAssessment,
  anchor: string,
  changing: StoredReview,
  reason: Extract<ReviewState["reason"], "opened" | "evidence-added" | "restoring" | "reprepared">,
  signal?: AbortSignal,
  evidenceCoveragePorts?: EvidenceCoverageV2Ports,
): Promise<ValidatedReview> {
  return publishPipelineAssessment(
    store,
    assessment,
    anchor,
    changing,
    reason,
    signal,
    evidenceCoveragePorts,
  );
}

export async function startPipelineReview(
  store: ReviewStore,
  assessment: PipelineAssessment,
  signal?: AbortSignal,
  anchorCaseHandle?: string,
  evidenceCoveragePorts?: EvidenceCoverageV2Ports,
): Promise<ValidatedReview> {
  return publishPipelineReview(
    store,
    assessment,
    signal,
    anchorCaseHandle,
    evidenceCoveragePorts,
  );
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

export interface PipelineMutationOptions {
  readonly projectionFactory?: ContextPipelineProjectionFactory;
  readonly exactSourceBlocks?: readonly string[];
  readonly authorizedSourceComparisons?: readonly AuthorizedSourceComparison[];
  readonly signal?: AbortSignal;
  readonly evidenceCoverage?: EvidenceCoverageV2Ports;
}

function pipelineClassificationInput(intake: ValidatedPreparation["root"]["intake"]) {
  return {
    request: intake.request,
    ...(intake.intent.status === "explicit" && intake.intent.intent !== null
      ? { explicitIntent: intake.intent.intent }
      : {}),
    sources: intake.sources.map(({ artifact }) => ({
      id: artifact.id,
      name: artifact.name,
      content: artifact.content,
      hash: artifact.hash,
    })),
  };
}

async function reevaluatePipelineReview(
  store: ReviewStore,
  candidate: ValidatedReview,
  changing: StoredReview,
  preparation: ValidatedPreparation,
  reason: Extract<ReviewState["reason"], "opened" | "evidence-added" | "restoring" | "reprepared">,
  options: PipelineMutationOptions = {},
  intakeOverride?: ValidatedPreparation["root"]["intake"],
): Promise<ValidatedReview> {
  if (candidate.pipeline === undefined
    || (candidate.state.schemaVersion !== 2 && candidate.state.schemaVersion !== 3)
    || candidate.state.pipeline === null) {
    throw new ReviewError("invalid-review", "Pipeline reevaluation requires a validated pipeline-backed review.");
  }
  const intake = intakeOverride ?? preparation.root.intake;
  const binary = classifyWorkflow(pipelineClassificationInput(intake));
  const classification = adaptBinaryWorkflowClassification(binary);
  const rebuilt = await preparePipelineMutation(
    candidate.preparation,
    intake,
    classification,
    store,
    preparation,
  );
  const sourceTypes = Object.fromEntries(
    rebuilt.root.intake.sources.map(({ artifact }) => [artifact.id, artifact.type]),
  );
  const baseReviewBinding = {
    generation: candidate.state.generation,
    revision: candidate.state.revision,
    preparation: candidate.pipeline.body.preparation,
  };
  const previousProjection = candidate.pipeline.body.projection;
  const projectionFactory = options.projectionFactory ?? ((context) => {
    const text = context.optimization.noise.preparedContext.context.preparedText;
    return {
      kind: previousProjection.kind,
      policyVersion: previousProjection.policyVersion,
      textHash: hashText(text),
      text,
    };
  });
  const scope = rebuilt.root.schemaVersion === 4 ? rebuilt.root.scope : undefined;
  const dependencies = createReviewPipelineDependencies(store, {
    ...(scope === undefined ? {} : { scope }),
    classification: binary,
    preparation: rebuilt,
  });
  const assessment = await runContextPipeline(
    {
      classificationInput: {
        intake,
        task: intake.request,
        sourceTypes,
      },
      currentReview: baseReviewBinding,
      baseReviewBinding,
      currentPolicy: BINARY_PIPELINE_POLICY,
      projectionFactory,
      ...(options.exactSourceBlocks === undefined ? {} : { exactSourceBlocks: options.exactSourceBlocks }),
      ...(options.authorizedSourceComparisons === undefined
        ? candidate.pipeline.body.originalAnalysis.authorizedSourceComparisons === undefined
          ? {}
          : { authorizedSourceComparisons: candidate.pipeline.body.originalAnalysis.authorizedSourceComparisons }
        : { authorizedSourceComparisons: options.authorizedSourceComparisons }),
    },
    dependencies,
    { signal: options.signal ?? new AbortController().signal },
  );
  return publishPipelineMutationReview(
    store,
    assessment,
    candidate.state.anchorCaseHandle,
    changing,
    reason,
    options.signal,
    options.evidenceCoverage,
  );
}

export async function startReview(store: ReviewStore, expectedAnchor: string): Promise<ValidatedReview> {
  if (!RetrievalHandleSchema.safeParse(expectedAnchor).success) {
    throw new ReviewError("invalid-request", "Starting a review requires an independently selected case handle.");
  }
  const previous = await readStoredReview(store);
  if ((previous?.state.schemaVersion === 2 || previous?.state.schemaVersion === 3)
    && previous.state.pipeline !== null
    && previous.state.anchorCaseHandle === expectedAnchor) {
    const candidate = await loadReview(store, expectedAnchor, bindingFor(previous.state));
    const { previous: storedPrevious, changing } = await beginReviewChange(store, expectedAnchor, candidate.binding, "opened");
    await validateReviewChange(store, storedPrevious, changing);
    const result = await reprepareContext(store, storedPrevious.state.caseHandle);
    return reevaluatePipelineReview(store, candidate, changing, result, "opened");
  }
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

export async function restoreReview(
  store: ReviewStore,
  expectedAnchor: string,
  binding: ReviewBinding,
  transformationId: string,
  options: PipelineMutationOptions = {},
): Promise<ValidatedReview> {
  if ("pipeline" in binding) {
    const candidate = await loadReview(store, expectedAnchor, binding);
    const { previous, changing } = await beginReviewChange(store, expectedAnchor, binding, "restoring");
    const preparation = await validateReviewChange(store, previous, changing);
    if (!preparation.document.mappings.some((mapping) => mapping.kind === "omitted" && mapping.transformationId === transformationId)) {
      throw new ReviewError("invalid-request", "Select an exact omission transformation in the displayed revision, not a shared blob handle.");
    }
    const result = await restoreOmission(store, previous.state.caseHandle, transformationId);
    return reevaluatePipelineReview(store, candidate, changing, result, "restoring", options);
  }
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

export async function reprepareReview(
  store: ReviewStore,
  expectedAnchor: string,
  binding: ReviewBinding,
  options: PipelineMutationOptions = {},
): Promise<ValidatedReview> {
  if ("pipeline" in binding) {
    const candidate = await loadReview(store, expectedAnchor, binding);
    const { previous, changing } = await beginReviewChange(store, expectedAnchor, binding, "reprepared");
    await validateReviewChange(store, previous, changing);
    const result = await reprepareContext(store, previous.state.caseHandle);
    return reevaluatePipelineReview(store, candidate, changing, result, "reprepared", options);
  }
  const { previous, changing } = await beginReviewChange(store, expectedAnchor, binding, "reprepared");
  await validateReviewChange(store, previous, changing);
  const result = await reprepareContext(store, previous.state.caseHandle);
  const subject = await subjectFor(store, expectedAnchor, result);
  const pending = await writeReview(store, changing, {
    ...changing.state, revision: changing.state.revision + 1, status: "pending", subject,
  });
  return loadReview(store, expectedAnchor, bindingFor(pending.state));
}

export function intakeWithEvidence(preparation: ValidatedPreparation, input: AddedEvidence) {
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
  options: PipelineMutationOptions = {},
): Promise<ValidatedReview> {
  const candidate = await loadReview(store, expectedAnchor, binding);
  intakeWithEvidence(candidate.preparation, input);
  if (candidate.pipeline !== undefined) {
    const { previous, changing } = await beginReviewChange(store, expectedAnchor, binding, "evidence-added");
    const preparation = await validateReviewChange(store, previous, changing);
    const intake = intakeWithEvidence(preparation, input);
    return reevaluatePipelineReview(store, candidate, changing, preparation, "evidence-added", options, intake);
  }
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

export function assertPipelineIntegrity(
  review: ValidatedReview,
  code: "unsafe-readiness" | "not-approved",
): void {
  if (review.pipeline === undefined) return;
  if (review.preparation.integrity !== "validated") {
    throw new ReviewError(
      code,
      "Validated preparation integrity is unavailable. Reprepare from trusted source evidence before approval or handoff.",
    );
  }
  if (review.state.schemaVersion !== 3 || review.evidenceCoverage === undefined) {
    throw new ReviewError(
      code,
      "This pipeline review has no current Evidence Coverage sidecar. Re-prepare through the current pipeline.",
    );
  }
}

export function assertEvidenceCoveragePermits(
  review: ValidatedReview,
  code: "unsafe-readiness" | "not-approved",
): EvidenceCoverageRecord | undefined {
  if (review.pipeline === undefined) return undefined;
  assertPipelineIntegrity(review, code);
  const sidecar = review.evidenceCoverage!;
  if (sidecar.body.gate.decision !== "proceed"
    || sidecar.body.deliveryProjection.status !== "sendable") {
    throw new ReviewError(
      code,
      sidecar.body.result.verdict === "invalid"
        ? "Evidence Coverage is invalid. Re-prepare from the validated source evidence."
        : "Evidence Coverage is insufficient. Add the reported evidence and re-prepare before continuing.",
    );
  }
  return sidecar;
}

export async function assertStoredPipelineIntegrity(
  store: ReviewStore,
  state: ReviewState,
  code: "unsafe-readiness" | "not-approved",
): Promise<void> {
  if (state.schemaVersion !== 2 && state.schemaVersion !== 3) return;
  if (state.pipeline === null) return;
  if (state.schemaVersion === 2) {
    throw new ReviewError(
      code,
      "This pipeline review has no current Evidence Coverage sidecar. Re-prepare through the current pipeline.",
    );
  }
  const assessment = await getPipelineAssessment(store, state.pipeline.assessment.handle);
  if (assessment.digest !== state.pipeline.assessment.digest) {
    throw new ReviewError(code, "The persisted pipeline assessment no longer matches the review.");
  }
  const sidecar = await getEvidenceCoverageRecord(store, state.pipeline.evidenceCoverage.handle);
  if (sidecar.digest !== state.pipeline.evidenceCoverage.digest
    || sidecar.body.assessmentDigest !== assessment.digest
    || sidecar.body.deliveryDigest !== state.pipeline.evidenceCoverage.deliveryDigest) {
    throw new ReviewError(
      code,
      "The Evidence Coverage sidecar no longer matches the current pipeline review.",
    );
  }
}

export async function assertStoredEvidenceCoveragePermits(
  store: ReviewStore,
  state: ReviewState,
  code: "unsafe-readiness" | "not-approved",
): Promise<void> {
  await assertStoredPipelineIntegrity(store, state, code);
  if (state.schemaVersion !== 3 || state.pipeline === null) return;
  const sidecar = await getEvidenceCoverageRecord(store, state.pipeline.evidenceCoverage.handle);
  if (sidecar.body.gate.decision !== "proceed"
    || sidecar.body.deliveryProjection.status !== "sendable") {
    throw new ReviewError(
      code,
      sidecar.body.result.verdict === "invalid"
        ? "Evidence Coverage is invalid. Re-prepare from the validated source evidence."
        : "Evidence Coverage is insufficient. Add the reported evidence and re-prepare before continuing.",
    );
  }
}

export async function consumeApprovedReview(store: ReviewStore, expectedAnchor: string, expectedBinding: ReviewBinding, decisionId: string) {
  const review = await loadReview(store, expectedAnchor, expectedBinding);
  if (review.state.status !== "approved" || review.state.decision?.id !== decisionId
    || (review.pipeline === undefined
      && review.preparation.document.context.readiness.status !== "ready")) {
    throw new ReviewError("not-approved", "There is no current user-issued approval for this exact review and payload. Nothing was handed off.");
  }
  const evidenceCoverage = assertEvidenceCoveragePermits(review, "not-approved");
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
    preparedText: evidenceCoverage?.body.deliveryProjection.text
      ?? review.preparation.document.context.preparedText,
    ...(evidenceCoverage === undefined
      ? {}
      : { deliveryDigest: evidenceCoverage.body.deliveryDigest }),
  });
}
