import {
  DEFAULT_REDUCTION_OPTIONS, EvidenceIdSchema, PREPARATION_LIMITS, PreparationRootSchema,
  RetrievalHandleSchema, hashBytes, utf8EstimateTokenizer,
} from "@context-overflow/core";
import type { IntakeOutput, PreparationRoot, PreparedContext, ReductionOptions, Tokenizer } from "@context-overflow/core";
import type { ContentStore } from "@context-overflow/retrieval";
import { IntegrityError } from "./errors.js";
import { planReduction } from "./plan.js";
import { caseHandleFor, decodeRecord, encodeRecord } from "./records.js";
import { readVerifiedBlob, validateAgainstRoot } from "./validate.js";

export interface ValidatedPreparation {
  integrity: "validated";
  caseHandle: string;
  root: PreparationRoot;
  document: PreparedContext;
}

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
