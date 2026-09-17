import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  DEFAULT_REDUCTION_OPTIONS,
  PREPARATION_LIMITS,
  PreparationRootSchema,
  SourceError,
  createSourceIndex,
  decodeUtf8,
  hashBytes,
  hashText,
  sourceLines,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import type {
  ExplicitSourceScope, IntakeOutput, PreparationRoot, ReductionOptions, Tokenizer, WorkflowClassification,
} from "@context-overflow/core";
import { classifyArtifact, classifyIntent } from "@context-overflow/classifiers";
import { IntegrityError, PreparationLimitError } from "./errors.js";

export function encodeRecord(value: unknown, limit: number): Uint8Array {
  const text = JSON.stringify(value);
  if (text === undefined) {
    throw new IntegrityError("invalid-package", "A persisted record must have a JSON representation.");
  }
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength > limit) {
    throw new PreparationLimitError("record-limit", `A serialized local record exceeds the limit of ${limit} bytes.`);
  }
  return bytes;
}

export function decodeRecord(bytes: Uint8Array, kind: "root" | "package", limit: number): unknown {
  if (bytes.byteLength > limit) {
    throw new PreparationLimitError("record-limit", `The stored ${kind} exceeds the limit of ${limit} bytes.`);
  }
  try {
    return JSON.parse(decodeUtf8(bytes));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof SourceError) {
      throw new IntegrityError(kind === "root" ? "invalid-root" : "invalid-package", `The stored ${kind} is not a complete UTF-8 JSON record. Restore it or prepare a new case.`, { cause: error });
    }
    throw error;
  }
}

export function checkRoot(root: PreparationRoot, tokenizer: Tokenizer): void {
  if (!isDeepStrictEqual(root.tokenizer, tokenizer.descriptor)) {
    throw new IntegrityError("unsupported-tokenizer", "The case requires a different tokenizer implementation/version. Supply that exact adapter; never substitute another counting method.");
  }
  for (const { artifact, classification } of root.intake.sources) {
    if (!isDeepStrictEqual(classification, classifyArtifact(artifact.content))) {
      throw new IntegrityError("invalid-root", `Source "${artifact.id}" has classification metadata inconsistent with its original content.`);
    }
  }
  const expectedIntent = classifyIntent(root.intake.request,
    root.intake.intent.status === "explicit" && root.intake.intent.intent !== null ? root.intake.intent.intent : undefined);
  if (!isDeepStrictEqual(root.intake.intent, expectedIntent)) {
    throw new IntegrityError("invalid-root", "Task intent must match the independent request or recorded explicit override, never artifact instructions.");
  }
  if (root.schemaVersion === 4) {
    const taskHash = root.intake.request === null ? null : hashText(root.intake.request);
    if (root.classification.taskHash !== taskHash
      || (root.task.presence === "present") !== (taskHash !== null)) {
      throw new IntegrityError("invalid-root", "Pipeline classification is not bound to the exact original intake task.");
    }
    const sources = root.intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash }));
    if (!isDeepStrictEqual(root.classification.sourceBindings, sources)) {
      throw new IntegrityError("invalid-root", "Pipeline classification is not bound to the exact original source snapshot.");
    }
    if (root.classification.status === "classified"
      && (root.evidenceContract === null || root.evidenceContract.workflow !== root.classification.workflow)) {
      throw new IntegrityError("invalid-root", "Pipeline evidence contract does not match its classification.");
    }
  }
  if (root.schemaVersion === 3 || (root.schemaVersion === 4 && root.scope !== undefined)) {
    const indexes = new Map(root.intake.sources.map(({ artifact }) => [artifact.id, createSourceIndex(artifact.content)]));
    let previousArtifactId = "";
    let previousEnd = 0;
    let hasSelectedRange = false;
    for (const scopedRange of root.scope?.ranges ?? []) {
      const index = indexes.get(scopedRange.artifactId);
      if (index === undefined) {
        throw new IntegrityError("invalid-root", "A scoped range names a source outside the original intake.");
      }
      let content: string;
      try {
        content = index.slice(scopedRange.range);
      } catch (error) {
        if (error instanceof SourceError) {
          throw new IntegrityError("invalid-root", "A scoped range has inconsistent source byte/character endpoints.", { cause: error });
        }
        throw error;
      }
      if (content.length === 0 || hashText(content) !== scopedRange.expectedHash) {
        throw new IntegrityError("invalid-root", "A scoped range does not match the exact nonempty original source bytes.");
      }
      if (scopedRange.artifactId < previousArtifactId
        || (scopedRange.artifactId === previousArtifactId && scopedRange.range.utf16.start < previousEnd)) {
        throw new IntegrityError("invalid-root", "Scoped ranges are not in canonical order or overlap.");
      }
      previousArtifactId = scopedRange.artifactId;
      previousEnd = scopedRange.range.utf16.end;
      hasSelectedRange ||= scopedRange.role === "selected";
    }
    if (!hasSelectedRange) {
      throw new IntegrityError("invalid-root", "Scoped preparation requires at least one selected range.");
    }
  }
  if (root.schemaVersion === 2 || (root.schemaVersion === 3 && root.restorations !== undefined)
    || (root.schemaVersion === 4 && root.restorations !== undefined)) {
    const { restorations, ...fields } = root;
    const parent = root.schemaVersion === 2
      ? caseHandleFor({ ...fields, schemaVersion: 1 } as PreparationRoot)
      : root.schemaVersion === 4
        ? caseHandleFor({ ...fields, schemaVersion: 4 } as PreparationRoot)
        : caseHandleFor({ ...fields, schemaVersion: 3 } as PreparationRoot);
    let current = parent;
    // Incremental prefix hashing verifies the entire history chain without
    // serializing the full original intake once per restored block.
    const historyHash = createHash("sha256").update(`${JSON.stringify(fields).slice(0, -1)},"restorations":[`);
    const history = restorations ?? [];
    for (const [position, choice] of history.entries()) {
      if (choice.fromCaseHandle !== current) {
        throw new IntegrityError("invalid-root", "A restoration history entry does not name its exact preceding case.");
      }
      historyHash.update(`${position === 0 ? "" : ","}${JSON.stringify(choice)}`);
      current = `blob:sha256:${historyHash.copy().update("]}").digest("hex")}`;
    }
    const indexes = new Map(root.intake.sources.map(({ artifact }) => [artifact.id, createSourceIndex(artifact.content)]));
    const boundaries = new Map(root.intake.sources.map(({ artifact }) => [
      artifact.id, new Set([0, ...Array.from(sourceLines(artifact.content), (line) => line.next)]),
    ]));
    const bySource = new Map<string, Array<(typeof history)[number]>>();
    for (const choice of history) {
      const index = indexes.get(choice.source.artifactId);
      const points = boundaries.get(choice.source.artifactId);
      const range = choice.source.range;
      if (index === undefined || points === undefined || range.utf16.start >= range.utf16.end
        || !points.has(range.utf16.start) || !points.has(range.utf16.end)) {
        throw new IntegrityError("invalid-root", "Restoration choices must retain nonempty complete physical lines from an original source.");
      }
      let content: string;
      try {
        content = index.slice(range);
      } catch (error) {
        if (error instanceof SourceError) {
          throw new IntegrityError("invalid-root", "A restoration choice has inconsistent source byte/character endpoints.", { cause: error });
        }
        throw error;
      }
      if (`blob:${hashText(content)}` !== choice.retrievalHandle) {
        throw new IntegrityError("invalid-root", "A restoration choice does not match the exact omitted bytes.");
      }
      const choices = bySource.get(choice.source.artifactId) ?? [];
      choices.push(choice);
      bySource.set(choice.source.artifactId, choices);
    }
    for (const choices of bySource.values()) {
      choices.sort((a, b) => a.source.range.utf16.start - b.source.range.utf16.start);
      let end = 0;
      for (const choice of choices) {
        if (choice.source.range.utf16.start < end) {
          throw new IntegrityError("invalid-root", "Restoration choices overlap or reuse an already retained occurrence.");
        }
        end = choice.source.range.utf16.end;
      }
    }
  }
}

export function createPreparationRoot(
  intake: IntakeOutput,
  options: ReductionOptions = DEFAULT_REDUCTION_OPTIONS,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
): PreparationRoot {
  const root = PreparationRootSchema.parse({ schemaVersion: 1, method: "reversible-v1", intake, options, tokenizer: tokenizer.descriptor });
  checkRoot(root, tokenizer);
  encodeRecord(root, PREPARATION_LIMITS.maxRootBytes);
  return root;
}

export function createPipelinePreparationRoot(
  intake: IntakeOutput,
  classification: WorkflowClassification,
  options: ReductionOptions = DEFAULT_REDUCTION_OPTIONS,
  tokenizer: Tokenizer = utf8EstimateTokenizer,
  scope?: ExplicitSourceScope,
): Extract<PreparationRoot, { schemaVersion: 4 }> {
  const task = intake.request === null
    ? { presence: "absent" as const, hash: null }
    : { presence: "present" as const, hash: hashText(intake.request) };
  const root = PreparationRootSchema.parse({
    schemaVersion: 4,
    method: "reversible-pipeline-v1",
    intake,
    options,
    tokenizer: tokenizer.descriptor,
    policy: {
      classifierVersion: classification.classifierVersion,
      analysisVersion: "analysis-v1",
      reductionPolicy: { id: "reversible", version: "v1" },
    },
    task,
    classification,
    evidenceContract: classification.status === "classified" ? classification.evidenceContract : null,
    ...(scope === undefined ? {} : { scope }),
  }) as Extract<PreparationRoot, { schemaVersion: 4 }>;
  checkRoot(root, tokenizer);
  encodeRecord(root, PREPARATION_LIMITS.maxRootBytes);
  return root;
}

export function caseHandleFor(root: PreparationRoot): string {
  return `blob:${hashBytes(encodeRecord(root, PREPARATION_LIMITS.maxRootBytes))}`;
}
