import { parseArgs } from "node:util";
import {
  countTokens,
  createPipelineFeatureSnapshot,
  createSufficiencyV2Pair,
  evaluateEvidenceGate,
  formatSufficiency,
  isPermitted,
  scoreDeveloperWorkflowEvidence,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import type { EvidenceGate, RequestedAction, SufficiencyV2Pair } from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";
import { ingest, parseIngestArguments } from "./ingest.js";
import { InputError } from "./input.js";

/**
 * Exit status for a durable action withheld for lack of evidence. A refusal that only
 * prints is not a control, so a caller must be able to observe it.
 */
export const BLOCKED_EXIT_CODE = 2;

function splitOptions(args: string[], flags: readonly string[], booleans: readonly string[]): number {
  // Gate options precede intake arguments so that --text, --request and source locators
  // reach the existing intake parser untouched.
  let boundary = 0;
  while (boundary < args.length) {
    const argument = args[boundary];
    if (argument === undefined) {
      break;
    }
    const name = argument.replace(/^--/, "");
    if (booleans.includes(name)) {
      boundary += 1;
    } else if (flags.includes(name)) {
      boundary += 2;
    } else if (flags.some((flag) => argument.startsWith(`--${flag}=`))) {
      boundary += 1;
    } else {
      break;
    }
  }
  return boundary;
}

function parseAction(value: string | undefined): RequestedAction {
  if (value === "read" || value === undefined) {
    return "read";
  }
  if (value === "write") {
    return "write";
  }
  throw new InputError(
    "invalid-input",
    "--action must be read, meaning ask a question, or write, meaning edit files or open a pull request.",
  );
}

export function renderGate(gate: EvidenceGate, sufficiencyV2?: SufficiencyV2Pair): string {
  const lines = [formatSufficiency(gate.sufficiency), ""];
  if (sufficiencyV2 !== undefined) {
    lines.push(
      `Shadow v2 raw score (pre-validation, non-enforcing): ${sufficiencyV2.raw.composite.percent}% (${sufficiencyV2.raw.effectiveVerdict}).`,
      "",
    );
  }
  lines.push(`Requested action: ${gate.requestedAction}`);
  lines.push(`Decision: ${gate.decision} (${gate.enforcement})`);
  if (gate.enforcement === "caution") {
    lines.push("PROCEED WITH CAUTION — the cause is present but the case is incomplete. This action is allowed; the gaps below travel with it.");
  }
  for (const reason of gate.reasons) {
    lines.push(`  - ${reason}`);
  }
  if (gate.override !== null) {
    lines.push(`Override: recorded by ${gate.override.actor} at ${gate.override.at}. The decision is unchanged.`);
    if (gate.override.reason !== null) {
      lines.push(`  Reason: ${gate.override.reason}`);
    }
  }
  lines.push(gate.uncertainty);
  return `${lines.join("\n")}\n`;
}

/**
 * context-overflow gate [--action read|write] [--json] [--override <actor> [--reason <text>]]
 *   --source-id <id> <file|-> ...
 *
 * Advisory on read, blocking on write. A question is never refused; a durable action on
 * insufficient evidence is withheld and exits with an observable status.
 */
export async function gateCommand(args: string[]): Promise<void> {
  const boundary = splitOptions(args, ["action", "override", "reason"], ["json"]);
  const { values, tokens } = parseArgs({
    args: args.slice(0, boundary),
    options: {
      action: { type: "string" },
      override: { type: "string" },
      reason: { type: "string" },
      json: { type: "boolean" },
    },
    strict: true,
    tokens: true,
  });
  for (const name of ["action", "override", "reason", "json"]) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new InputError("invalid-input", `Provide --${name} only once.`);
    }
  }
  if (values.reason !== undefined && values.override === undefined) {
    throw new InputError("invalid-input", "--reason records why an override was taken, so it requires --override <actor>.");
  }
  const requestedAction = parseAction(values.action);
  const intake = await ingest(parseIngestArguments(args.slice(boundary)));
  const ledger = extractEvidence(intake);
  const preparedText = intake.sources.map(({ artifact }) => artifact.content).join("\n");
  const gate = evaluateEvidenceGate({
    integrity: "unvalidated",
    readiness: { status: "unvalidated", reasons: ["This command scores supplied context; it does not run the validated preparation pipeline."] },
    sourceTypes: intake.sources.map(({ artifact }) => artifact.type),
    sources: intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name, content: artifact.content })),
    evidence: ledger.evidence,
    estimatedContextTokens: countTokens(preparedText, utf8EstimateTokenizer).count,
    intent: intake.intent.intent,
    intentStatus: intake.intent.status,
    requestedAction,
    ...(values.override === undefined ? {} : {
      override: { actor: values.override, at: new Date().toISOString(), reason: values.reason ?? null },
    }),
  });
  const snapshot = createPipelineFeatureSnapshot({
    request: intake.request,
    intent: intake.intent.intent,
    intentStatus: intake.intent.status,
    sources: intake.sources.map(({ artifact }) => artifact),
    integrity: "unvalidated",
    readiness: { status: "unvalidated", reasons: ["This command scores raw supplied sources before preparation."] },
    requestedAction: requestedAction === "write" ? "durable-write" : "read",
  });
  const rawV2 = scoreDeveloperWorkflowEvidence({
    phase: "raw",
    snapshot,
    sources: intake.sources.map(({ artifact }) => artifact),
    evidence: ledger.evidence,
    warnings: [],
  });
  const sufficiencyV2 = createSufficiencyV2Pair(rawV2, null, null);
  process.stdout.write(values.json === true
    ? `${JSON.stringify({ ...gate, sufficiencyV2 }, null, 2)}\n`
    : renderGate(gate, sufficiencyV2));
  if (!isPermitted(gate)) {
    process.exitCode = BLOCKED_EXIT_CODE;
  }
}
