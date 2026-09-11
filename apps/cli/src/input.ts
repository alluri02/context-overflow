import { constants, promises as fs } from "node:fs";
import { basename } from "node:path";
import type { Readable } from "node:stream";
import {
  INTAKE_LIMITS,
  IdentifierSchema,
  SourceError,
  TextSchema,
  decodeUtf8,
} from "@context-overflow/core";
import type { ArtifactInput } from "@context-overflow/core";

export type InputSource =
  | { readonly kind: "file"; readonly id: string; readonly path: string }
  | { readonly kind: "stdin"; readonly id: string }
  | { readonly kind: "text"; readonly id: string; readonly content: string };

type InputErrorCode =
  | "invalid-input"
  | "duplicate-source-id"
  | "duplicate-stdin"
  | "source-count-limit"
  | "source-limit"
  | "total-limit"
  | "empty-input"
  | "missing-input"
  | "unreadable-input"
  | "unsupported-input"
  | "malformed-input";

export class InputError extends Error {
  override readonly name = "InputError";
  readonly code: InputErrorCode;

  constructor(code: InputErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

function limitError(source: InputSource, remainingBytes: number): InputError {
  return remainingBytes < INTAKE_LIMITS.maxSourceBytes
    ? new InputError("total-limit", `Source "${source.id}" exceeds the remaining combined input limit of 4 MiB.`)
    : new InputError("source-limit", `Source "${source.id}" exceeds the per-source limit of 1 MiB.`);
}

export function validateSources(sources: readonly InputSource[]): void {
  if (sources.length === 0) {
    throw new InputError("missing-input", "Provide at least one source, each preceded by --source-id <id>.");
  }
  if (sources.length > INTAKE_LIMITS.maxSources) {
    throw new InputError("source-count-limit", "The source count exceeds the limit of 32.");
  }
  const ids = new Set<string>();
  let hasStdin = false;
  let textBytes = 0;
  for (const source of sources) {
    IdentifierSchema.parse(source.id);
    if (ids.has(source.id)) {
      throw new InputError("duplicate-source-id", `Duplicate source ID "${source.id}". Use a distinct ID for every source/revision.`);
    }
    ids.add(source.id);
    switch (source.kind) {
      case "stdin":
        if (hasStdin) {
          throw new InputError("duplicate-stdin", "Stdin may appear only once; it cannot be replayed as another source.");
        }
        hasStdin = true;
        break;
      case "file":
        TextSchema.parse(source.path);
        if (source.path.length === 0 || source.path.includes("\0")) {
          throw new InputError("invalid-input", `Source "${source.id}" requires a nonempty local path without NUL characters.`);
        }
        if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(source.path)) {
          throw new InputError("unsupported-input", `Source "${source.id}" is a URL. Only local paths, stdin (-), and --text are supported.`);
        }
        break;
      case "text": {
        const length = Buffer.byteLength(TextSchema.parse(source.content), "utf8");
        if (length === 0) {
          throw new InputError("empty-input", `Source "${source.id}" is empty. Provide nonempty UTF-8 text.`);
        }
        if (length > INTAKE_LIMITS.maxSourceBytes) {
          throw limitError(source, INTAKE_LIMITS.maxTotalBytes);
        }
        textBytes += length;
        break;
      }
    }
  }
  if (textBytes > INTAKE_LIMITS.maxTotalBytes) {
    throw new InputError("total-limit", "Pasted sources exceed the combined input limit of 4 MiB.");
  }
}

function rethrowReadError(error: unknown, source: InputSource): never {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    const code = error.code;
    if (["ENOENT", "ENOTDIR"].includes(code)) {
      throw new InputError("missing-input", `Source "${source.id}": Cannot read the input file (${code}). Check the path and that it exists.`, { cause: error });
    }
    if (code === "EISDIR") {
      throw new InputError("unsupported-input", `Source "${source.id}": Expected a regular UTF-8 file, not a directory.`, { cause: error });
    }
    if (code === "EBUSY") {
      throw new InputError("unreadable-input", `Source "${source.id}": Cannot read input (EBUSY). Close the process holding the file or release its conflicting file handle, then retry.`, { cause: error });
    }
    if (["EACCES", "EPERM", "ELOOP", "ENAMETOOLONG", "EINVAL", "EIO", "EBADF", "EAGAIN", "EMFILE", "ENFILE", "ERR_STREAM_PREMATURE_CLOSE"].includes(code)) {
      throw new InputError("unreadable-input", `Source "${source.id}": Cannot read input (${code}). Check read permissions and the path or pipe; retry after resolving the I/O error.`, { cause: error });
    }
  }
  throw error;
}

async function readFileBytes(source: Extract<InputSource, { kind: "file" }>, remainingBytes: number): Promise<Uint8Array> {
  try {
    const file = await fs.open(source.path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile()) {
        throw new InputError("unsupported-input", `Source "${source.id}": Expected a regular UTF-8 file, not a directory or special device.`);
      }
      const limit = Math.min(INTAKE_LIMITS.maxSourceBytes, remainingBytes);
      if (stat.size > limit) {
        throw limitError(source, remainingBytes);
      }
      const buffer = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < buffer.length) {
        const result = await file.read(buffer, length, buffer.length - length, length);
        if (result.bytesRead === 0) {
          break;
        }
        length += result.bytesRead;
      }
      if (length > limit) {
        throw limitError(source, remainingBytes);
      }
      return buffer.subarray(0, length);
    } finally {
      await file.close();
    }
  } catch (error) {
    rethrowReadError(error, source);
  }
}

async function readStdinBytes(source: InputSource, remainingBytes: number, stdin: Readable): Promise<Uint8Array> {
  if ("isTTY" in stdin && stdin.isTTY === true) {
    throw new InputError("unsupported-input", `Source "${source.id}": Stdin is interactive. Pipe UTF-8 bytes or use --text for pasted text.`);
  }
  const limit = Math.min(INTAKE_LIMITS.maxSourceBytes, remainingBytes);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for await (const chunk of stdin) {
      if (!(chunk instanceof Uint8Array)) {
        throw new InputError("unsupported-input", `Source "${source.id}": Stdin must deliver raw bytes, not a pre-decoded text stream.`);
      }
      length += chunk.byteLength;
      if (length > limit) {
        throw limitError(source, remainingBytes);
      }
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) {
    rethrowReadError(error, source);
  }
  return Buffer.concat(chunks, length);
}

export async function readSource(
  source: InputSource,
  remainingBytes = INTAKE_LIMITS.maxTotalBytes,
  stdin: Readable = process.stdin,
): Promise<ArtifactInput> {
  validateSources([source]);
  if (!Number.isSafeInteger(remainingBytes) || remainingBytes < 0 || remainingBytes > INTAKE_LIMITS.maxTotalBytes) {
    throw new InputError("invalid-input", "Remaining byte budget must be a nonnegative integer no larger than 4 MiB.");
  }
  let content: string;
  if (source.kind === "text") {
    content = source.content;
  } else {
    const bytes = source.kind === "file"
      ? await readFileBytes(source, remainingBytes)
      : await readStdinBytes(source, remainingBytes, stdin);
    try {
      content = decodeUtf8(bytes);
    } catch (error) {
      if (error instanceof SourceError) {
        throw new InputError("malformed-input", `Source "${source.id}": ${error.message}`, { cause: error });
      }
      throw error;
    }
  }
  if (content.length === 0) {
    const label = source.kind === "file" ? "File" : source.kind === "stdin" ? "Stdin" : "Text";
    throw new InputError("empty-input", `Source "${source.id}": ${label} is empty. Provide nonempty UTF-8 text.`);
  }
  if (Buffer.byteLength(content, "utf8") > Math.min(INTAKE_LIMITS.maxSourceBytes, remainingBytes)) {
    throw limitError(source, remainingBytes);
  }
  return {
    id: source.id,
    type: "unknown",
    name: source.kind === "file" ? basename(source.path) : source.kind === "stdin" ? "stdin" : "pasted-text",
    content,
    timestamp: null,
    metadata: source.kind === "file"
      ? { origin: "local-file", path: source.path }
      : { origin: source.kind === "stdin" ? "stdin" : "pasted-text" },
  };
}

export async function loadSources(sources: readonly InputSource[], stdin: Readable = process.stdin): Promise<ArtifactInput[]> {
  // Preflight the whole argument list before consuming stdin or opening any file.
  validateSources(sources);
  const inputs: ArtifactInput[] = [];
  let remainingBytes = INTAKE_LIMITS.maxTotalBytes;
  for (const source of sources) {
    if (remainingBytes === 0) {
      throw limitError(source, remainingBytes);
    }
    const input = await readSource(source, remainingBytes, stdin);
    inputs.push(input);
    remainingBytes -= Buffer.byteLength(input.content, "utf8");
  }
  return inputs;
}
