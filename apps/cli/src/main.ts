import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import {
  ArtifactOutputSchema,
  ContractError,
  IdentifierSchema,
  SourceError,
  countTokens,
  createArtifact,
  decodeUtf8,
  utf8EstimateTokenizer,
} from "@context-overflow/core";

const MAX_SOURCE_BYTES = 1024 * 1024;
const HELP = `Context Overflow - foundation artifact CLI

Usage:
  context-overflow artifact --source-id <id> <file>
  context-overflow --help

Reads one nonempty, regular UTF-8 file (maximum 1 MiB).
Emits a schema-versioned artifact and an explicitly estimated token count as JSON.
Source IDs must be unique per source/revision, using ASCII letters, digits, ".", "_" or "-".
No classification, extraction, reduction, approval, model call, or agent handoff runs.
`;

class CliError extends Error {
  override readonly name = "CliError";
}

async function readSource(path: string): Promise<Uint8Array> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) {
      throw new CliError("Expected a regular UTF-8 file, not a directory or special device.");
    }
    if (stat.size > MAX_SOURCE_BYTES) {
      throw new CliError("File exceeds the foundation CLI limit of 1 MiB.");
    }
    const buffer = Buffer.alloc(MAX_SOURCE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const result = await file.read(buffer, length, buffer.length - length, length);
      if (result.bytesRead === 0) {
        break;
      }
      length += result.bytesRead;
    }
    if (length > MAX_SOURCE_BYTES) {
      throw new CliError("File exceeds the foundation CLI limit of 1 MiB.");
    }
    if (length === 0) {
      throw new CliError("File is empty. Provide a nonempty UTF-8 fixture.");
    }
    return buffer.subarray(0, length);
  } finally {
    await file.close();
  }
}

async function main(args: string[]): Promise<void> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "help")) {
    process.stdout.write(HELP);
    return;
  }
  if (args[0] !== "artifact") {
    throw new CliError("Expected the artifact command. Run context-overflow --help for usage.");
  }
  const { values, positionals, tokens } = parseArgs({
    args: args.slice(1),
    options: { "source-id": { type: "string" } },
    allowPositionals: true,
    strict: true,
    tokens: true,
  });
  if (tokens.filter((token) => token.kind === "option" && token.name === "source-id").length > 1) {
    throw new CliError("Provide --source-id only once; source identity must not be ambiguous.");
  }
  const path = positionals[0];
  if (positionals.length !== 1 || path === undefined || path.length === 0 || path === "-") {
    throw new CliError("Provide exactly one local file. Stdin and multiple inputs are not implemented yet.");
  }
  if (values["source-id"] === undefined) {
    throw new CliError("Missing --source-id <id>; identity must be supplied, not inferred from the content hash.");
  }
  const id = IdentifierSchema.parse(values["source-id"]);
  const content = decodeUtf8(await readSource(path));
  const artifact = createArtifact({
    id,
    type: "unknown",
    name: basename(path),
    content,
    timestamp: null,
    metadata: { origin: "local-file" },
  });
  const output = ArtifactOutputSchema.parse({
    schemaVersion: 1,
    artifact,
    tokenCount: countTokens(content, utf8EstimateTokenizer),
  });
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  let message: string;
  if (error instanceof ContractError) {
    message = error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
  } else if (error instanceof CliError || error instanceof SourceError) {
    message = error.message;
  } else if (error instanceof Error && "code" in error && typeof error.code === "string") {
    if (error.code.startsWith("ERR_PARSE_ARGS")) {
      message = `${error.message}. Run context-overflow --help for usage.`;
    } else if (["ENOENT", "EACCES", "EPERM", "EISDIR", "ENOTDIR", "ELOOP", "ENAMETOOLONG", "EINVAL"].includes(error.code)) {
      message = `Cannot read the input file (${error.code}). Check the path, read permissions, and that it is a regular file.`;
    } else {
      throw error;
    }
  } else {
    throw error;
  }
  process.stderr.write(`Context Overflow: ${message}\n`);
  process.exitCode = 1;
}
