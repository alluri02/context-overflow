import { createHash } from "node:crypto";
import { z } from "zod";

export const TextSchema = z.string().refine((value) => value.isWellFormed(), {
  message: "Text must contain valid Unicode scalar values; unpaired surrogates are not supported.",
});

export const DescriptionSchema = TextSchema.refine((value) => value.trim().length > 0, {
  message: "A nonblank description is required.",
});

export const IdentifierSchema = z.string().min(1).max(128).regex(
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
  "Use 1-128 ASCII letters, digits, dots, underscores, or hyphens, starting with a letter or digit.",
);

export const HashSchema = z.string().length(71).regex(
  /^sha256:[0-9a-f]{64}$/,
  "Expected sha256: followed by 64 lowercase hexadecimal digits.",
);

export const OffsetRangeSchema = z.strictObject({
  start: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  end: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
}).refine((range) => range.end >= range.start, {
  message: "Range end must be greater than or equal to start.",
  path: ["end"],
});

export const SourceRangeSchema = z.strictObject({
  utf16: OffsetRangeSchema,
  utf8: OffsetRangeSchema,
});

export type SourceRange = z.infer<typeof SourceRangeSchema>;

export class SourceError extends Error {
  override readonly name = "SourceError";
}

export function decodeUtf8(bytes: Uint8Array): string {
  try {
    // ignoreBOM retains U+FEFF in the text rather than silently consuming its bytes.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) {
      throw new SourceError("Input is not valid UTF-8. Export the source as UTF-8 without replacing invalid bytes.", {
        cause: error,
      });
    }
    throw error;
  }
}

export function hashBytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function hashText(content: string): string {
  return hashBytes(Buffer.from(TextSchema.parse(content), "utf8"));
}

function isScalarBoundary(content: string, offset: number): boolean {
  if (offset === 0 || offset === content.length) {
    return true;
  }
  const before = content.charCodeAt(offset - 1);
  const after = content.charCodeAt(offset);
  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}

export function sourceRangeFor(content: string, start: number, end: number): SourceRange {
  TextSchema.parse(content);
  const utf16 = OffsetRangeSchema.parse({ start, end });
  if (end > content.length) {
    throw new SourceError(`Range end ${end} exceeds the source length of ${content.length} UTF-16 code units.`);
  }
  if (!isScalarBoundary(content, start) || !isScalarBoundary(content, end)) {
    throw new SourceError("Range endpoints must not split a Unicode surrogate pair.");
  }
  return {
    utf16,
    utf8: {
      start: Buffer.byteLength(content.slice(0, start), "utf8"),
      end: Buffer.byteLength(content.slice(0, end), "utf8"),
    },
  };
}

export function sliceSource(content: string, input: SourceRange): string {
  const range = SourceRangeSchema.parse(input);
  const expected = sourceRangeFor(content, range.utf16.start, range.utf16.end);
  if (range.utf8.start !== expected.utf8.start || range.utf8.end !== expected.utf8.end) {
    throw new SourceError("UTF-8 byte offsets do not match the UTF-16 range in the original source.");
  }
  return content.slice(range.utf16.start, range.utf16.end);
}

export interface SourceIndex {
  readonly content: string;
  readonly byteLength: number;
  rangeFor(start: number, end: number): SourceRange;
  slice(range: SourceRange): string;
}

export function createSourceIndex(input: string): SourceIndex {
  const content = TextSchema.parse(input);
  // One prefix table per source avoids re-encoding every prefix in dense ledgers.
  const offsets = new Float64Array(content.length + 1);
  let bytes = 0;
  for (let position = 0; position < content.length; position += 1) {
    const unit = content.charCodeAt(position);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      offsets[position + 1] = -1;
      position += 1;
      bytes += 4;
    } else {
      bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
    }
    offsets[position + 1] = bytes;
  }
  function rangeFor(start: number, end: number): SourceRange {
    const utf16 = OffsetRangeSchema.parse({ start, end });
    if (end > content.length) {
      throw new SourceError(`Range end ${end} exceeds the source length of ${content.length} UTF-16 code units.`);
    }
    const byteStart = offsets[start];
    const byteEnd = offsets[end];
    if (byteStart === undefined || byteEnd === undefined) {
      throw new SourceError("Range endpoints are outside the indexed source.");
    }
    if (byteStart < 0 || byteEnd < 0) {
      throw new SourceError("Range endpoints must not split a Unicode surrogate pair.");
    }
    return { utf16, utf8: { start: byteStart, end: byteEnd } };
  }
  return Object.freeze({
    content,
    byteLength: bytes,
    rangeFor,
    slice(input: SourceRange): string {
      const range = SourceRangeSchema.parse(input);
      const expected = rangeFor(range.utf16.start, range.utf16.end);
      if (range.utf8.start !== expected.utf8.start || range.utf8.end !== expected.utf8.end) {
        throw new SourceError("UTF-8 byte offsets do not match the UTF-16 range in the original source.");
      }
      return content.slice(range.utf16.start, range.utf16.end);
    },
  });
}

export function evidenceIdFor(artifactId: string, input: SourceRange, category: string): string {
  const id = IdentifierSchema.parse(artifactId);
  const range = SourceRangeSchema.parse(input);
  const label = IdentifierSchema.parse(category);
  return `evidence:${id}:${range.utf16.start}:${range.utf16.end}:${label}`;
}

export interface SourceLine {
  start: number;
  end: number;
  next: number;
  text: string;
}

export function* sourceLines(content: string): Generator<SourceLine> {
  let start = 0;
  for (let position = 0; position < content.length; position += 1) {
    const unit = content.charCodeAt(position);
    if (unit !== 10 && unit !== 13) {
      continue;
    }
    const end = position;
    if (unit === 13 && content.charCodeAt(position + 1) === 10) {
      position += 1;
    }
    yield { start, end, next: position + 1, text: content.slice(start, end) };
    start = position + 1;
  }
  if (start < content.length) {
    yield { start, end: content.length, next: content.length, text: content.slice(start) };
  }
}
