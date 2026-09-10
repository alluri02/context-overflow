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
import type { IntakeOutput, PreparationRoot, ReductionOptions, Tokenizer } from "@context-overflow/core";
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
  if (root.schemaVersion === 2) {
    const { restorations, ...fields } = root;
    let parent = caseHandleFor({ ...fields, schemaVersion: 1 });
    // Incremental prefix hashing verifies the entire history chain without
    // serializing the full original intake once per restored block.
    const historyHash = createHash("sha256").update(`${JSON.stringify(fields).slice(0, -1)},"restorations":[`);
    for (const [position, choice] of restorations.entries()) {
      if (choice.fromCaseHandle !== parent) {
        throw new IntegrityError("invalid-root", "A restoration history entry does not name its exact preceding case.");
      }
      historyHash.update(`${position === 0 ? "" : ","}${JSON.stringify(choice)}`);
      parent = `blob:sha256:${historyHash.copy().update("]}").digest("hex")}`;
    }
    const indexes = new Map(root.intake.sources.map(({ artifact }) => [artifact.id, createSourceIndex(artifact.content)]));
    const boundaries = new Map(root.intake.sources.map(({ artifact }) => [
      artifact.id, new Set([0, ...Array.from(sourceLines(artifact.content), (line) => line.next)]),
    ]));
    const bySource = new Map<string, typeof root.restorations>();
    for (const choice of root.restorations) {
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

export function caseHandleFor(root: PreparationRoot): string {
  return `blob:${hashBytes(encodeRecord(root, PREPARATION_LIMITS.maxRootBytes))}`;
}
