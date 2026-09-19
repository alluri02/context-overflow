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
import { CaseFileError } from "@context-overflow/casefile";
import { AuditError } from "@context-overflow/observability";
import { ingest, parseIngestArguments } from "./ingest.js";
import { InputError, readSource } from "./input.js";
import { prepare, retrieve } from "./preparation.js";
import { previewCommand, reviewCommand } from "./review.js";

const HELP = `Context Overflow - the evidence layer for coding agents

Know whether the answer is even in the context before you trust it.

Usage:
  context-overflow telemetry setup [--audit-root <absolute directory>]
    [--host copilot|agency-copilot] [--json]
  context-overflow telemetry status [--json]
  context-overflow telemetry disable [--json]
  context-overflow dashboard [--port <0-65535>]
    [--mode interactive|simulated-test|offline-eval|live-eval] [--json]
  context-overflow dashboard --demo [--port <0-65535>] [--json]
  context-overflow dashboard --audit-root <absolute directory> [--port <0-65535>]
    [--mode interactive|simulated-test|offline-eval|live-eval] [--json]
  context-overflow ask "<your question>" [--log <file|->] [--autopilot] [--json]
  context-overflow demo [--out <local-directory>] [--json] [--keep-workspace]
  context-overflow attack [--store <directory>] --case <saved-case-handle>
    [--vector <elide-protected-span|rewrite-protected-span|tamper-source-blob|
      tamper-omission-blob|tamper-case-root|forge-package-record>] ... [--json]
  context-overflow casefile export [--store <directory>] --case <saved-case-handle>
    [--out <local JSON path>]
  context-overflow casefile verify <case-file> [--json]
  context-overflow casefile diff <earlier-case-file> <later-case-file> [--json]
  context-overflow casefile issue <case-file> [--attachment <name>] [--out <markdown path>]
  context-overflow casefile replay <case-file>
  context-overflow gate [--action read|write] [--json] [--override <actor> [--reason <text>]]
    --source-id <id> <file|-> ...
  context-overflow eval [--repeat <1-3>] [--fixture <bundled-id>] [--output <local-directory>] [--json]
    [--model <concrete-model>] [--max-calls <1-24>]
    [--live --cli-path <absolute Copilot executable> --consent <exact-offline-plan-fingerprint>]
  context-overflow eval finding <report.json> <report.json> [...] [--json]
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

ask is the one-command path: paste a log, get the prompt that should be sent instead.
It scores the evidence, reduces the noise, and prints the prepared prompt. When the cause
is absent it sends nothing and exits 2, naming what to supply. --autopilot sends anyway
with an explicit incomplete-evidence banner prepended, telling the model to name what is
missing rather than infer it.

dashboard reads versioned session audit files and combines canonical ContextAssessment
classification, confidence, token reduction, CQ signals and evidence gaps with observed
offer, decision, gate and submission events. With no source flag it reads the enabled
user-local telemetry configuration. --demo selects explicitly manufactured fixtures;
--audit-root selects another directory. Neither real-data path falls back to demo data.
The local dashboard is read-only, has no approval endpoints, and makes no model or
remote analytics calls.

telemetry setup creates a private user-local configuration and audit directory for
automatic-paste production capture. The extension loads it on startup. status reads
the current configuration; disable stops future capture after the host restarts.

Evidence sufficiency is the headline result of prep, review and the plugin. It is adeterministic percentage of the evidence classes a task requires, with an explicit list of
files the failure names but the context does not contain. It is not a probability, a
confidence score, a correctness guarantee, or approval to send anything.
The evidence gate has exactly two outcomes: proceed, or gather more evidence. There is no
model tier, no router and no automatic model switch anywhere in this tool.

demo runs the bundled red-herring scenario end to end, offline and deterministically. Model
answers in the demo are authored recorded transcripts, clearly labeled, never live calls.
attack copies a case into a private workspace, tampers it, and proves the pipeline refuses.
It never modifies the case you point it at, and exits nonzero if any tampered case is accepted.

casefile export produces a portable, hash-verified evidence bundle: the sufficiency report,
every protected occurrence with exact provenance and SHA-256, every omission handle, the
prepared payload digest and a replay prompt digest. verify recomputes all of it and fails
closed on any mismatch. diff compares two exports. issue renders a GitHub-ready body. replay
prints the exact prompt any agent or model can rerun later without the original files.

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
Sources whose family is not confidently recognized are never reduced at all.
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
eval finding compares saved live reports for different models and states whether a prepared case
closed the gap between them. It is an observation over these fixtures, never a recommendation,
and it refuses to produce a finding from offline, simulated or non-comparable reports.

gate scores supplied context and decides what the agent may do with it. It is advisory on
read and enforced on write: a question is never refused. On a durable action, enforcement
is graduated by verdict. A partial case, where the cause is present but incomplete,
proceeds with caution and exits 0. An insufficient case, where the cause is absent
entirely, is withheld and exits 2 so a caller can observe it.
--override <actor> records that a human accepted the risk of a withheld action; it never
alters the decision, so the refusal stays on the record. An inferred non-diagnostic
intent escalates to the diagnose profile when failure evidence is present, because a fix
cannot be grounded without first diagnosing the failure; an explicit --intent is always
honoured.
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
  if (args[0] === "dashboard") {
    const { dashboardCommand } = await import("./dashboard.js");
    await dashboardCommand(args.slice(1));
    return;
  }
  if (args[0] === "telemetry") {
    const { telemetryCommand } = await import("./telemetry.js");
    await telemetryCommand(args.slice(1));
    return;
  }
  if (args[0] === "eval") {
    const { evaluationCommand } = await import("./evaluation.js");
    await evaluationCommand(args.slice(1));
    return;
  }
  if (args[0] === "demo") {
    const { demoCommand } = await import("./demo.js");
    await demoCommand(args.slice(1));
    return;
  }
  if (args[0] === "attack") {
    const { attackCommand } = await import("./attack.js");
    await attackCommand(args.slice(1));
    return;
  }
  if (args[0] === "casefile") {
    const { caseFileCommand } = await import("./casefile.js");
    await caseFileCommand(args.slice(1));
    return;
  }
  if (args[0] === "gate") {
    const { gateCommand } = await import("./gate.js");
    await gateCommand(args.slice(1));
    return;
  }
  if (args[0] === "ask") {
    const { askCommand } = await import("./ask.js");
    await askCommand(args.slice(1));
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
    throw new CliError("Expected the artifact command, ask, ingest, extract, prep, retrieve, review, preview, telemetry, dashboard, casefile, gate, attack, demo, handoff, or eval. Run context-overflow --help for usage.");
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
  } else if (error instanceof PluginError || error instanceof EvaluationError || error instanceof CaseFileError || error instanceof AuditError) {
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
