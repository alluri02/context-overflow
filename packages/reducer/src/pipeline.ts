import {
  DEFAULT_REDUCTION_OPTIONS, EvidenceIdSchema, PREPARATION_LIMITS, PreparationRootSchema,
  RetrievalHandleSchema, hashBytes, utf8EstimateTokenizer,
} from "@context-overflow/core";
import type {
  ExplicitSourceScope, IntakeOutput, PreparationRoot, PreparedContext, ReductionOptions, Tokenizer,
  WorkflowClassification,
} from "@context-overflow/core";
import type { ContentStore } from "@context-overflow/retrieval";
import { IntegrityError } from "./errors.js";
import { buildPlan, planReduction } from "./plan.js";
import type { ReductionPlan } from "./plan.js";
import { caseHandleFor, checkRoot, createPipelinePreparationRoot, decodeRecord, encodeRecord } from "./records.js";
import { readVerifiedBlob, validateAgainstRoot } from "./validate.js";

export interface ValidatedPreparation {
  integrity: "validated";
  caseHandle: string;
  root: PreparationRoot;
  document: PreparedContext;
}

export type PreparationMigrationResult =
  | { status: "migrated"; previousCaseHandle: string; preparation: ValidatedPreparation; oldReviewInvalidated: true }
  | { status: "migration-required"; reason: "historical-policy-unavailable" | "unsupported-root-version" };

export async function loadPreparedContext(
  store: ContentStore,
  expectedCaseHandle: string,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
): Promise<ValidatedPreparation> {
  if (!RetrievalHandleSchema.safeParse(expectedCaseHandle).success) {
    throw new IntegrityError("invalid-root", "An independently expected blob:sha256 case handle is required; self-reported package roots are not trusted.");
  }
  const rootBytes = await readVerifiedBlob(store, expectedCaseHandle);
  const parsed = PreparationRootSchema.safeParse(decodeRecord(rootBytes, "root", PREPARATION_LIMITS.maxRootBytes));
  if (!parsed.success) {
    throw new IntegrityError("invalid-root", "The case root has an invalid original-intake, policy or tokenizer contract.", { cause: parsed.error });
  }
  const root = parsed.data;
  if (caseHandleFor(root) !== expectedCaseHandle) {
    throw new IntegrityError("case-mismatch", "The stored root is not the exact canonical case named by the caller.");
  }
  const packageBytes = await store.getPackage(expectedCaseHandle);
  const document = await validateAgainstRoot(root, decodeRecord(packageBytes, "package", PREPARATION_LIMITS.maxDocumentBytes), store, tokenizer);
  if (!Buffer.from(encodeRecord(document, PREPARATION_LIMITS.maxDocumentBytes)).equals(packageBytes)) {
    throw new IntegrityError("invalid-package", "The persisted package encoding changed or contains noncanonical/duplicate JSON fields.");
  }
  return { integrity: "validated", caseHandle: expectedCaseHandle, root, document };
}

export async function prepareContext(
  intake: IntakeOutput,
  store: ContentStore,
  options: ReductionOptions = DEFAULT_REDUCTION_OPTIONS,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
): Promise<ValidatedPreparation> {
  const plan = planReduction(intake, options, tokenizer);
  return persistReductionPlan(plan, store, tokenizer);
}

/** Explicit v4 coordinator seam; legacy prepareContext remains v1 by default. */
export async function preparePipelineContext(
  intake: IntakeOutput,
  classification: WorkflowClassification,
  store: ContentStore,
  options: ReductionOptions = DEFAULT_REDUCTION_OPTIONS,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
  scope?: ExplicitSourceScope,
): Promise<ValidatedPreparation> {
  const plan = buildPlan(createPipelinePreparationRoot(intake, classification, options, tokenizer, scope), tokenizer);
  return persistReductionPlan(plan, store, tokenizer);
}

export async function migrateToPipelinePreparation(
  store: ContentStore,
  expectedCaseHandle: string,
  classification: WorkflowClassification,
  options?: ReductionOptions,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
): Promise<PreparationMigrationResult> {
  const current = await loadPreparedContext(store, expectedCaseHandle, tokenizer);
  if (current.root.schemaVersion === 4) {
    return { status: "migration-required", reason: "historical-policy-unavailable" };
  }
  const preparation = await preparePipelineContext(
    current.root.intake,
    classification,
    store,
    options ?? current.root.options,
    tokenizer,
    current.root.schemaVersion === 3 ? current.root.scope : undefined,
  );
  return { status: "migrated", previousCaseHandle: expectedCaseHandle, preparation, oldReviewInvalidated: true };
}

export async function prepareScopedContext(
  root: Extract<PreparationRoot, { schemaVersion: 3 }>,
  store: ContentStore,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
): Promise<ValidatedPreparation> {
  checkRoot(root, tokenizer);
  return persistReductionPlan(buildPlan(root, tokenizer), store, tokenizer);
}

export async function persistReductionPlan(
  plan: ReductionPlan,
  store: ContentStore,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
): Promise<ValidatedPreparation> {
  const rootBytes = encodeRecord(plan.root, PREPARATION_LIMITS.maxRootBytes);
  const handle = await store.putBlob(rootBytes);
  if (handle !== plan.document.caseHandle) {
    throw new IntegrityError("invalid-root", "The store returned the wrong case-root identity.");
  }
  for (const [expectedHandle, bytes] of plan.blobs) {
    if (await store.putBlob(bytes) !== expectedHandle) {
      throw new IntegrityError("stored-content", "The store returned the wrong source/omission identity.");
    }
  }
  // Publish the package last. Readers never use it without re-anchoring the root,
  // canonical occurrences, mappings, transformations and every referenced blob.
  await store.putPackage(handle, encodeRecord(plan.document, PREPARATION_LIMITS.maxDocumentBytes));
  return loadPreparedContext(store, handle, tokenizer);
}

export async function restoreOmission(
  store: ContentStore,
  expectedCaseHandle: string,
  transformationId: string,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
): Promise<ValidatedPreparation> {
  const parent = await loadPreparedContext(store, expectedCaseHandle, tokenizer);
  const omission = parent.document.mappings.find((mapping) =>
    mapping.kind === "omitted" && mapping.transformationId === transformationId);
  if (omission?.kind !== "omitted") {
    throw new IntegrityError("unknown-retrieval", "Select an exact omission transformation from this case; a shared content handle is not an occurrence.");
  }
  const previousRestorations = parent.root.schemaVersion === 2 || parent.root.schemaVersion === 3 || parent.root.schemaVersion === 4
    ? (parent.root.restorations ?? []) : [];
  const restorations = [
    ...previousRestorations,
    {
      fromCaseHandle: expectedCaseHandle,
      transformationId,
      source: omission.source,
      retrievalHandle: omission.retrievalHandle,
    },
  ];
  const root = PreparationRootSchema.parse(parent.root.schemaVersion === 3 || parent.root.schemaVersion === 4 ? {
    ...parent.root,
    restorations,
  } : {
    schemaVersion: 2,
    method: parent.root.method,
    intake: parent.root.intake,
    options: parent.root.options,
    tokenizer: parent.root.tokenizer,
    restorations,
  });
  checkRoot(root, tokenizer);
  return persistReductionPlan(buildPlan(root, tokenizer), store, tokenizer);
}

export async function reprepareContext(
  store: ContentStore,
  expectedCaseHandle: string,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
): Promise<ValidatedPreparation> {
  const { root } = await loadPreparedContext(store, expectedCaseHandle, tokenizer);
  return persistReductionPlan(buildPlan(root, tokenizer), store, tokenizer);
}

export type RetrievalTarget = { handle: string } | { evidenceId: string };

export async function retrieveContent(
  store: ContentStore,
  expectedCaseHandle: string,
  target: RetrievalTarget,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
): Promise<Uint8Array> {
  if ("handle" in target ? !RetrievalHandleSchema.safeParse(target.handle).success : !EvidenceIdSchema.safeParse(target.evidenceId).success) {
    throw new IntegrityError("unknown-retrieval", "Supply one valid blob handle or protected occurrence ID, not a filesystem path.");
  }
  const { document } = await loadPreparedContext(store, expectedCaseHandle, tokenizer);
  if ("handle" in target) {
    const entry = document.context.retrievalIndex.find((value) => value.handle === target.handle);
    if (entry === undefined) {
      throw new IntegrityError("unknown-retrieval", "That blob is not a source or omission belonging to the independently expected case.");
    }
    const bytes = await readVerifiedBlob(store, entry.handle);
    if (bytes.byteLength !== entry.byteLength) {
      throw new IntegrityError("stored-content", "Retrieved content length changed after validation.");
    }
    return bytes;
  }
  const position = document.context.evidenceManifest.findIndex((span) => span.id === target.evidenceId);
  const span = document.context.evidenceManifest[position];
  const coverage = document.evidenceCoverage[position];
  if (span === undefined || coverage === undefined) {
    throw new IntegrityError("unknown-retrieval", "That protected occurrence does not belong to the independently expected case.");
  }
  const bytes = await readVerifiedBlob(store, coverage.storage.handle);
  const exact = bytes.subarray(coverage.storage.range.utf8.start, coverage.storage.range.utf8.end);
  if (hashBytes(exact) !== span.hash || !Buffer.from(span.content, "utf8").equals(exact)) {
    throw new IntegrityError("evidence-coverage", "Retrieved occurrence bytes changed after validation.");
  }
  return exact;
}
