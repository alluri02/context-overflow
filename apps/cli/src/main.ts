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
import { IntegrityError, PreparationLimitError } from "@context-overflow/reducer";
import { StoreError } from "@context-overflow/retrieval";
import { ReviewError } from "@context-overflow/review";
import { PluginError, publicError } from "@context-overflow/plugin/errors";
import { EvaluationError } from "@context-overflow/eval";
import { ingest, parseIngestArguments } from "./ingest.js";
import { InputError, readSource } from "./input.js";
import { prepare, retrieve } from "./preparation.js";
import { previewCommand, reviewCommand } from "./review.js";

const HELP = `Context Overflow - local reversible context preparation

Usage:
  context-overflow eval [--repeat <1-3>] [--fixture <bundled-id>] [--output <local-directory>] [--json]
    [--model <concrete-model>] [--max-calls <1-24>]
    [--live --cli-path <absolute Copilot executable> --consent <exact-offline-plan-fingerprint>]
  context-overflow handoff [--config <absolute JSON path>] --anchor <saved-review-anchor>
    --receipt <absolute saved CLI/MCP receipt JSON path>
  context-overflow preview [--store <directory>] --case <saved-case-handle> [--port <0-65535>]
  context-overflow review <start|inspect|text|retrieve|restore|reprepare|approve|reject|revoke>
    [--store <directory>] --case <saved-review-anchor> [action options]
  context-overflow prep [--store <directory>] [--neighbors <0-100>] [--json]
    [--request <text>] [--intent <intent>]
    --source-id <id> <file|-> [--source-id <id> --text <text>] ...
  context-overflow retrieve [--store <directory>] --case <case-handle>
    --handle <blob-handle> | --evidence <occurrence-id>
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
Classification does not authorize actions. Intake/extraction JSON contains complete original source text.
Token counts are explicitly estimated, not model usage.

artifact preserves the legacy one-file, unclassified ArtifactOutput JSON contract.
extract adds a source-verifiable EvidenceLedger with exact protected occurrences,
independent heuristic priorities and explicit uncertainty warnings. Unknown sources are scanned.
Extraction limits: 65,536 spans, 16 MiB overlapping evidence bytes, 4,096 warnings.
Limits fail the entire extraction, never silently dropping protected evidence.
Source IDs must be unique per source/revision, using ASCII letters, digits, ".", "_" or "-".
prep uses the same intake path, canonical extraction, reversible reduction and fail-closed validation.
Put preparation-only --store, --neighbors and --json options BEFORE normal intake arguments.
Default stdout is the complete rendered payload, including task, warnings, source/omission handles.
--json explicitly emits LOCAL diagnostics with original snapshots, not reduced model input.
Counts compare complete original/prepared rendered payloads using the same declared estimator.
Unique evidence, code/diffs, mixed/unknown sources and configurable neighbors are kept conservatively.
Readiness (ready, needs-evidence, blocked) is not user approval or diagnostic completeness.
The default store is .context-overflow; custom stores also contain their own Git exclusion.
retrieve requires the independently saved case handle and revalidates the package and all blobs.
Retrieval writes exact original UTF-8 bytes to stdout, with no added newline.
preview explicitly starts a fresh local React receipt on 127.0.0.1; browser refresh is read-only.
One active review per trusted store: start/reopen supersedes any previous review, never approves it.
review start resets approval and preserves same-case restoration history.
review inspect [--json] shows a bounded receipt; --section evidence|transformations|warnings|mappings|retrieval|restorations
  [--source <id>] [--offset <n>] [--limit <1-100>] pages complete local ledgers.
review text --view original|prepared|omission|evidence [--source <id>|--omission <transform-id>|--evidence <id>]
  [--offset <n>] [--limit <2-16384>] [--json] inspects bounded, scalar-safe text.
  Original requires a source; prepared without a source is the complete framed payload.
review retrieve --handle <blob>|--omission <transform-id>|--evidence <id> writes exact bytes without a newline.
review restore --omission <transform-id> [--revision <n>] [--json] retains that exact block in a NEW validated case.
review reprepare [--revision <n>] [--json] retains restoration choices but requires fresh approval even for identical bytes.
review approve [--revision <n>] [--json] requires a real interactive TTY and exact typed confirmation; no --yes mode.
review reject [--revision <n>] [--json] records rejection; review revoke invalidates the review.
Readiness never grants approval. Decisions bind to the exact case, package/payload digests, preparation epochs and review generation.
Inspecting/retrieving never starts a review or grants approval. Only the explicit handoff command can invoke Copilot.
handoff verifies the current real user decision and sends only approved preparedText to a new isolated, tool-denied session.
It requires configured installed Copilot/auth and an explicit model; no old conversation, extra prompt, fallback or retries.
eval defaults to offline: all authored synthetic fixtures, exact pipeline gates and unavailable real quality/usage.
Original/prepared sides use the same full core framing, question, supported settings and declared repeats.
Live eval is a SEPARATE evaluation-only consent boundary for immutable bundled synthetic fixtures, not arbitrary user files.
It requires explicit access/model, total max-calls and the exact output-bound offline consent fingerprint.
Durable reservations count possibly sent/failed/interrupted attempts; restarts do not reset the allowance or retry a side.
There is no --yes, arbitrary dataset, paid judge, model switch, MCP evaluation/approval tool or inference in default eval/CI.
Model-tier guidance is metadata after readiness: missing facts always favor Gather More Evidence over Deep.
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
  if (args[0] === "handoff") {
    const { handoffCommand } = await import("@context-overflow/plugin");
    await handoffCommand(args.slice(1));
    return;
  }
  if (args[0] === "eval") {
    const { evaluationCommand } = await import("./evaluation.js");
    await evaluationCommand(args.slice(1));
    return;
  }
  if (args[0] === "preview" || args[0] === "review") {
    await (args[0] === "preview" ? previewCommand(args.slice(1)) : reviewCommand(args.slice(1)));
    return;
  }
  if (args[0] === "prep" || args[0] === "retrieve") {
    await (args[0] === "prep" ? prepare(args.slice(1)) : retrieve(args.slice(1)));
    return;
  }
  if (args[0] !== "artifact") {
    throw new CliError("Expected the artifact command, ingest, extract, prep, retrieve, review, preview, handoff, or eval. Run context-overflow --help for usage.");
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
  if (process.argv[2] === "handoff") {
    const details = publicError(error);
    message = `[${details.code}] ${details.message}`;
  } else if (error instanceof PluginError || error instanceof EvaluationError) {
    message = `[${error.code}] ${error.message}`;
  } else if (error instanceof ContractError) {
    message = error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
  } else if (error instanceof InputError || error instanceof EvidenceLimitError || error instanceof PreparationLimitError
    || error instanceof IntegrityError || error instanceof StoreError || error instanceof ReviewError) {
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
