import { isDeepStrictEqual } from "node:util";
import {
  DEFAULT_REDUCTION_OPTIONS,
  PREPARATION_LIMITS,
  PreparationRootSchema,
  SourceError,
  decodeUtf8,
  hashBytes,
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
