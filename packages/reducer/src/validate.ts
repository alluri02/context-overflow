import { isDeepStrictEqual } from "node:util";
import {
  DEFAULT_REDUCTION_OPTIONS, PREPARATION_LIMITS, PreparedContextSchema, SourceError,
  createSourceIndex, hashBytes, utf8EstimateTokenizer,
} from "@context-overflow/core";
import type {
  IntakeOutput, PreparationRoot, PreparedContext, ReductionOptions, SourceIndex, SourceMapping, Tokenizer,
} from "@context-overflow/core";
import type { ContentStore } from "@context-overflow/retrieval";
import { IntegrityError } from "./errors.js";
import { buildPlan } from "./plan.js";
import { tokenChange } from "./policy.js";
import { caseHandleFor, checkRoot, createPreparationRoot, encodeRecord } from "./records.js";

export async function readVerifiedBlob(store: ContentStore, handle: string): Promise<Uint8Array> {
  const bytes = await store.getBlob(handle);
  if (`blob:${hashBytes(bytes)}` !== handle) {
    throw new IntegrityError("stored-content", "Returned store bytes do not match the independently expected retrieval handle.");
  }
  return bytes;
}

function sourceSlice(index: SourceIndex, range: SourceMapping["source"]["range"], label: string): string {
  try {
    return index.slice(range);
  } catch (error) {
    if (error instanceof SourceError) {
      throw new IntegrityError("source-coverage", `${label} has invalid original/output UTF-16 or UTF-8 endpoints.`, { cause: error });
    }
    throw error;
  }
}

export async function validateAgainstRoot(
  root: PreparationRoot,
  input: unknown,
  store: ContentStore,
  tokenizer: Tokenizer,
): Promise<PreparedContext> {
  checkRoot(root, tokenizer);
  const parsed = PreparedContextSchema.safeParse(input);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.join(".") || "package";
    throw new IntegrityError("invalid-package", `Invalid preparation contract at ${path}. No package was accepted.`, { cause: parsed.error });
  }
  const document = parsed.data;
  const caseHandle = caseHandleFor(root);
  if (document.caseHandle !== caseHandle || document.context.id !== `context-${caseHandle.slice("blob:sha256:".length)}`) {
    throw new IntegrityError("case-mismatch", "Package identity does not match the independently expected original intake, policy and tokenizer.");
  }
  const rootBytes = await readVerifiedBlob(store, caseHandle);
  if (!Buffer.from(encodeRecord(root, PREPARATION_LIMITS.maxRootBytes)).equals(rootBytes)) {
    throw new IntegrityError("invalid-root", "The persisted case does not match the independently supplied original snapshot.");
  }

  // Re-extract from the independent original. Validating a submitted ledger
  // against its own snapshot cannot detect a removed, otherwise-valid occurrence.
  const expected = buildPlan(root, tokenizer).document;
  if (!isDeepStrictEqual(document.context.evidenceManifest, expected.context.evidenceManifest)
    || !isDeepStrictEqual(document.evidenceCoverage, expected.evidenceCoverage)) {
    throw new IntegrityError("evidence-coverage", "Protected occurrence membership, identity, content or locations differ from canonical original-source extraction.");
  }
  if (!isDeepStrictEqual(document.context.retrievalIndex, expected.context.retrievalIndex)) {
    throw new IntegrityError("stored-content", "Retrieval entries do not completely match the independently expected source and omission occurrences.");
  }
  const sourceIndexes = new Map(root.intake.sources.map(({ artifact }) => [artifact.id, createSourceIndex(artifact.content)]));
  const output = createSourceIndex(document.context.preparedText);
  const omittedById = new Map<string, Extract<SourceMapping, { kind: "omitted" }>>();
  let sourceOrder = 0;
  let sourcePosition = 0;
  let outputPosition = 0;
  for (const mapping of document.mappings) {
    const artifact = root.intake.sources[sourceOrder]?.artifact;
    const index = sourceIndexes.get(mapping.source.artifactId);
    if (artifact === undefined || index === undefined || mapping.source.artifactId !== artifact.id
      || mapping.source.range.utf16.start !== sourcePosition || mapping.source.range.utf16.end <= sourcePosition) {
      throw new IntegrityError("source-coverage", "Source mappings are missing, duplicated, reordered, overlapping or reference a foreign source.");
    }
    const original = sourceSlice(index, mapping.source.range, "A source mapping");
    const rendered = sourceSlice(output, mapping.outputRange, "An output mapping");
    if (mapping.outputRange.utf16.start < outputPosition || mapping.outputRange.utf16.end <= mapping.outputRange.utf16.start) {
      throw new IntegrityError("source-coverage", "Output mappings overlap, move backwards or have empty destinations.");
    }
    if (mapping.kind === "retained" && rendered !== original) {
      throw new IntegrityError("source-coverage", "Retained text is not exactly the original source range, including newlines and Unicode.");
    }
    if (mapping.kind === "omitted") {
      if (omittedById.has(mapping.transformationId)) {
        throw new IntegrityError("transformation-provenance", "An omission transformation was reused for a different source interval.");
      }
      omittedById.set(mapping.transformationId, mapping);
    }
    sourcePosition = mapping.source.range.utf16.end;
    outputPosition = mapping.outputRange.utf16.end;
    if (sourcePosition === artifact.content.length) {
      sourceOrder += 1;
      sourcePosition = 0;
    }
  }
  if (sourceOrder !== root.intake.sources.length || sourcePosition !== 0) {
    throw new IntegrityError("source-coverage", "Retained and omitted intervals do not account for every original source byte.");
  }

  const blobs = new Map<string, Uint8Array>();
  for (const entry of document.context.retrievalIndex) {
    const bytes = await readVerifiedBlob(store, entry.handle);
    if (bytes.byteLength !== entry.byteLength || hashBytes(bytes) !== entry.hash) {
      throw new IntegrityError("stored-content", "A retrieval entry has missing or corrupt content, length or hash.");
    }
    for (const reference of entry.sources) {
      const index = sourceIndexes.get(reference.artifactId);
      if (index === undefined || !Buffer.from(sourceSlice(index, reference.range, "A retrieval reference"), "utf8").equals(bytes)) {
        throw new IntegrityError("stored-content", "Stored content does not match each independently anchored original source occurrence.");
      }
    }
    blobs.set(entry.handle, bytes);
  }
  for (const [position, span] of document.context.evidenceManifest.entries()) {
    const coverage = document.evidenceCoverage[position];
    const index = sourceIndexes.get(span.artifactId);
    if (coverage === undefined || index === undefined || sourceSlice(index, span.range, "A protected occurrence") !== span.content) {
      throw new IntegrityError("evidence-coverage", "A protected occurrence is absent or no longer matches the original source.");
    }
    const stored = blobs.get(coverage.storage.handle);
    const exact = stored?.subarray(coverage.storage.range.utf8.start, coverage.storage.range.utf8.end);
    if (exact === undefined || hashBytes(exact) !== span.hash || !Buffer.from(span.content, "utf8").equals(exact)) {
      throw new IntegrityError("evidence-coverage", "A protected occurrence is not exactly recoverable from its stored byte range.");
    }
    if (coverage.outputRange !== null && sourceSlice(output, coverage.outputRange, "A protected output occurrence") !== span.content) {
      throw new IntegrityError("evidence-coverage", "A displayed protected occurrence was rewritten or moved to an incorrect output range.");
    }
  }
  if (omittedById.size !== document.context.transformations.length) {
    throw new IntegrityError("transformation-provenance", "Every omission must have exactly one transformation record.");
  }
  for (const record of document.context.transformations) {
    const omission = omittedById.get(record.id);
    const index = omission === undefined ? undefined : sourceIndexes.get(omission.source.artifactId);
    if (omission === undefined || index === undefined || record.retrievalHandle !== omission.retrievalHandle || record.operation === "restore") {
      throw new IntegrityError("transformation-provenance", "A transformation is missing, foreign, or inconsistent with the corresponding omission.");
    }
    const content = sourceSlice(index, omission.source.range, "An omission");
    const bytes = blobs.get(omission.retrievalHandle);
    if (bytes === undefined || !Buffer.from(content, "utf8").equals(bytes)) {
      throw new IntegrityError("stored-content", "An omitted interval is not exactly retrievable.");
    }
    let representative = "";
    if (record.operation === "collapse-repetition") {
      const reference = record.affectedRanges[0];
      if (reference === undefined || reference.artifactId !== omission.source.artifactId) {
        throw new IntegrityError("transformation-provenance", "A repetition has no representative in the correct original source.");
      }
      representative = sourceSlice(index, reference.range, "A repeat representative");
      if (representative.length === 0 || representative.length * (record.occurrenceCount - 1) !== content.length
        || representative.repeat(record.occurrenceCount - 1) !== content) {
        throw new IntegrityError("transformation-provenance", "Collapsed repetitions are not exact copies of the retained representative.");
      }
    }
    const rendered = sourceSlice(output, omission.outputRange, "An omission marker");
    if (!isDeepStrictEqual(record.tokenChange, tokenChange(representative + content, representative + rendered, tokenizer))) {
      throw new IntegrityError("transformation-provenance", "Transformation token counts/delta do not include the actual displayed replacement.");
    }
    if (record.tokenChange.delta >= 0) {
      throw new IntegrityError("transformation-provenance", "A reduction must save tokens after counting its actual final omission marker.");
    }
  }
  if (!isDeepStrictEqual(document.mappings, expected.mappings)
    || !isDeepStrictEqual(document.context.transformations, expected.context.transformations)
    || document.context.preparedText !== expected.context.preparedText) {
    throw new IntegrityError("transformation-provenance", "Prepared text, mapping placement or ordered transformation provenance differs from the deterministic policy applied to the original.");
  }
  if (!isDeepStrictEqual(document.context.warnings, expected.context.warnings)
    || !isDeepStrictEqual(document.context.readiness, expected.context.readiness)
    || !isDeepStrictEqual(document.tokenChange, expected.tokenChange)) {
    throw new IntegrityError("invalid-package", "Readiness, warnings or full-payload token counts were changed or omit original-source uncertainty.");
  }
  if (document.context.transformations.length > 0 && document.tokenChange.delta >= 0) {
    throw new IntegrityError("transformation-provenance", "A reduced package must be smaller after counting the entire rendered payload.");
  }
  return document;
}

export async function validatePreparedContext(
  original: IntakeOutput,
  input: unknown,
  store: ContentStore,
  options: ReductionOptions = DEFAULT_REDUCTION_OPTIONS,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
): Promise<PreparedContext> {
  return validateAgainstRoot(createPreparationRoot(original, options, tokenizer), input, store, tokenizer);
}
