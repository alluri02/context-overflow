import { parseArgs } from "node:util";
import {
  ArtifactOutputSchema,
  ContractError,
  IdentifierSchema,
  SourceError,
  countTokens,
  createArtifact,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import { EvidenceLimitError, extractEvidence } from "@context-overflow/evidence";
import { ingest, parseIngestArguments } from "./ingest.js";
import { InputError, readSource } from "./input.js";

const HELP = `Context Overflow - local artifact intake and evidence extraction

Usage:
  context-overflow extract [--request <text>] [--intent <intent>]
    --source-id <id> <file|-> [--source-id <id> --text <text>] ...
  context-overflow ingest [--request <text>] [--intent <intent>]
    --source-id <id> <file|-> [--source-id <id> --text <text>] ...
  context-overflow artifact --source-id <id> <file>
  context-overflow --help

ingest and extract read sources in argument order; each input needs a preceding --source-id.
Use - once for raw UTF-8 stdin, --text for pasted text, or a regular local file.
Limits (inclusive): 1 MiB/source, 4 MiB combined, 32 sources, 16 KiB task request.
Only zero-byte sources are empty; whitespace, BOM, NUL, and newlines are preserved.
URLs and special files are unsupported. Nothing is silently truncated.

Intent: diagnose, explain, summarize, review, implement. --intent is an explicit override.
Without --request or --intent, intent is unknown. Artifacts never supply task instructions.
Deterministic labels expose mixed/unknown families and ambiguous/unknown intents.
Classification does not authorize actions. JSON contains complete original source text.
Token counts are explicitly estimated, not model usage.

artifact preserves the legacy one-file, unclassified ArtifactOutput JSON contract.
extract adds a source-verifiable EvidenceLedger with exact protected occurrences,
independent heuristic priorities and explicit uncertainty warnings. Unknown sources are scanned.
Extraction limits: 65,536 spans, 16 MiB overlapping evidence bytes, 4,096 warnings.
Limits fail the entire extraction, never silently dropping protected evidence.
Source IDs must be unique per source/revision, using ASCII letters, digits, ".", "_" or "-".
No reduction, whole-pipeline integrity clearance, approval, model call, or agent handoff runs.
`;

class CliError extends Error {
  override readonly name = "CliError";
}

async function main(args: string[]): Promise<void> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "help")) {
    process.stdout.write(HELP);
    return;
  }
  if (args[0] === "ingest" || args[0] === "extract") {
    const intake = await ingest(parseIngestArguments(args.slice(1)));
    const output = args[0] === "extract" ? extractEvidence(intake) : intake;
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    return;
  }
  if (args[0] !== "artifact") {
    throw new CliError("Expected the artifact command, ingest command, or extract command. Run context-overflow --help for usage.");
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
    throw new CliError("Provide exactly one local file for artifact. Use ingest for stdin, pasted text, or multiple inputs.");
  }
  if (values["source-id"] === undefined) {
    throw new CliError("Missing --source-id <id>; identity must be supplied, not inferred from the content hash.");
  }
  const id = IdentifierSchema.parse(values["source-id"]);
  const input = await readSource({ kind: "file", id, path });
  const artifact = createArtifact({
    ...input,
    metadata: { origin: "local-file" },
  });
  const output = ArtifactOutputSchema.parse({
    schemaVersion: 1,
    artifact,
    tokenCount: countTokens(input.content, utf8EstimateTokenizer),
  });
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  let message: string;
  if (error instanceof ContractError) {
    message = error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
  } else if (error instanceof InputError || error instanceof EvidenceLimitError) {
    message = `[${error.code}] ${error.message}`;
  } else if (error instanceof CliError || error instanceof SourceError) {
    message = error.message;
  } else if (error instanceof Error && "code" in error && typeof error.code === "string") {
    if (error.code.startsWith("ERR_PARSE_ARGS")) {
      message = `${error.message}. Run context-overflow --help for usage.`;
    } else {
      throw error;
    }
  } else {
    throw error;
  }
  process.stderr.write(`Context Overflow: ${message}\n`);
  process.exitCode = 1;
}
