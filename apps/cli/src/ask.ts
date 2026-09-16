import { parseArgs } from "node:util";
import {
  createPipelineFeatureSnapshot,
  createPreparedScoringEnvelope,
  createScoringRepresentation,
  evaluateEvidenceGate,
  formatSufficiency,
  scoreDeveloperWorkflowEvidence,
  selectScoringProfileV2Detailed,
} from "@context-overflow/core";
import type { EvidenceGate, IntakeOutput } from "@context-overflow/core";
import { prepareContext } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import { ingest } from "./ingest.js";
import { InputError } from "./input.js";

/**
 * Exit status when the cause is absent and the caller is not in autopilot. A refusal
 * that only prints is not a control, so a caller must be able to observe it.
 */
export const INSUFFICIENT_EXIT_CODE = 2;

const RULE = "-".repeat(78);

function heading(text: string): string {
  return `\n${RULE}\n${text}\n${RULE}\n`;
}

function percent(before: number, after: number): string {
  if (before <= 0) {
    return "0%";
  }
  return `${Math.round((1 - after / before) * 100)}%`;
}

/**
 * The banner that travels with a prompt sent despite absent evidence. It is prepended to
 * the prompt itself rather than merely printed, so the warning reaches the model that
 * would otherwise answer confidently from evidence it never had.
 */
function cautionBanner(gate: EvidenceGate): string {
  const missing = gate.sufficiency.requirements
    .filter((requirement) => requirement.status !== "present")
    .map((requirement) => `- ${requirement.label}: ${requirement.finding}`);
  const named = gate.sufficiency.namedButAbsent.map((entry) => `- ${entry.reference}`);
  return [
    "[CONTEXT OVERFLOW - INCOMPLETE EVIDENCE]",
    `Evidence sufficiency: ${gate.sufficiency.percent}% (${gate.sufficiency.verdict}).`,
    "The following required evidence is missing or incomplete:",
    ...missing,
    ...(named.length === 0 ? [] : ["Files this failure names that were never supplied:", ...named]),
    "Do not assert a root cause that depends on evidence listed above as absent.",
    "Say what is missing instead of inferring it.",
    "",
  ].join("\n");
}

export async function askCommand(args: string[]): Promise<void> {
  const { values, positionals, tokens } = parseArgs({
    args,
    options: {
      log: { type: "string" },
      store: { type: "string" },
      autopilot: { type: "boolean" },
      intent: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
    strict: true,
    tokens: true,
  });
  for (const name of ["log", "store", "autopilot", "intent", "json"]) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new InputError("invalid-input", `Provide --${name} only once.`);
    }
  }
  const request = positionals.join(" ").trim();
  if (request.length === 0) {
    throw new InputError(
      "invalid-input",
      'ask requires the question you would have typed, for example: ask "fix this error" --log build.log',
    );
  }
  const path = values.log ?? "-";
  const intake: IntakeOutput = await ingest({
    sources: [path === "-" ? { kind: "stdin", id: "pasted" } : { kind: "file", id: "pasted", path }],
    request,
    ...(values.intent === undefined ? {} : { intent: values.intent as IntakeOutput["intent"]["intent"] & {} }),
  });

  const originalText = intake.sources.map(({ artifact }) => artifact.content).join("\n");
  const store = await FileSystemStore.open(values.store ?? ".context-overflow");
  const prepared = await prepareContext(intake, store);
  const gate = evaluateEvidenceGate({
    integrity: "validated",
    readiness: prepared.document.context.readiness,
    sourceTypes: intake.sources.map(({ artifact }) => artifact.type),
    sources: intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name, content: artifact.content })),
    evidence: prepared.document.context.evidenceManifest,
    estimatedContextTokens: prepared.document.tokenChange.after.count,
    intent: intake.intent.intent,
    intentStatus: intake.intent.status,
    // Sending a prompt is a durable act for the person who reads the answer, so an
    // absent cause is enforced rather than merely noted.
    requestedAction: "write",
  });
  const scoringSnapshot = createPipelineFeatureSnapshot({
    request: intake.request,
    intent: intake.intent.intent,
    intentStatus: intake.intent.status,
    sources: intake.sources.map(({ artifact }) => artifact),
    target: {
      subject: null,
      repository: null,
      revision: null,
      runId: null,
      pathCaseSensitivity: "sensitive",
      artifactIds: intake.sources.map(({ artifact }) => artifact.id),
      authoritativePaths: [],
    },
    profileSelection: selectScoringProfileV2Detailed({
      explicitProfile: null,
      intent: intake.intent.intent,
      intentStatus: intake.intent.status,
      request: intake.request,
      sourceTypes: intake.sources.map(({ artifact }) => artifact.type),
    }),
    integrity: prepared.integrity,
    readiness: prepared.document.context.readiness,
    requestedAction: "durable-write",
  });
  const sufficiencyV2 = scoreDeveloperWorkflowEvidence(createPreparedScoringEnvelope({
    snapshot: scoringSnapshot,
    sources: intake.sources.map(({ artifact }) => artifact),
    evidence: prepared.document.context.evidenceManifest,
    warnings: prepared.document.context.warnings,
    representation: createScoringRepresentation({
      payload: prepared.document.context.preparedText,
      evidence: prepared.document.context.evidenceManifest,
      visibleEvidenceIds: prepared.document.evidenceCoverage
        .filter((coverage) => coverage.outputRange !== null)
        .map((coverage) => coverage.evidenceId),
      tokenChange: prepared.document.tokenChange,
      transformations: prepared.document.context.transformations,
      mappings: prepared.document.mappings,
      restorations: prepared.root.schemaVersion === 2 ? prepared.root.restorations : [],
      warnings: prepared.document.context.warnings,
    }),
  }));

  const before = prepared.document.tokenChange.before.count;
  const after = prepared.document.tokenChange.after.count;
  const blocked = gate.enforcement === "blocking";
  const send = !blocked || values.autopilot === true;

  if (values.json === true) {
    process.stdout.write(`${JSON.stringify({
      kind: "ask-decision",
      request,
      sent: send,
      autopilot: values.autopilot === true,
      enforcement: gate.enforcement,
      tokens: { before, after, saved: before - after },
      gate,
      sufficiencyV2,
      prompt: send ? promptFor(gate, request, prepared.document.context.preparedText, blocked) : null,
    }, null, 2)}\n`);
    if (!send) {
      process.exitCode = INSUFFICIENT_EXIT_CODE;
    }
    return;
  }

  const out: string[] = [];
  out.push(heading("1. What you pasted"));
  out.push(`${intake.sources.length} source(s), ${originalText.split("\n").length.toLocaleString()} lines, ~${before.toLocaleString()} estimated tokens.`);
  out.push(`Question: ${request}`);

  out.push(heading("2. Is the answer even in there?"));
  out.push(formatSufficiency(gate.sufficiency));
  out.push(sufficiencyV2.status === "scored"
    ? `Shadow v2 prepared score (non-enforcing): ${sufficiencyV2.report.composite.percent}% (${sufficiencyV2.report.effectiveVerdict}).`
    : `Shadow v2 prepared score unavailable: ${sufficiencyV2.reason}.`);

  if (blocked) {
    out.push(heading(values.autopilot === true ? "3. Autopilot: sending with caution" : "3. Not enough evidence to answer"));
    if (values.autopilot === true) {
      out.push("The cause is not present in what you pasted. Autopilot is on, so the prompt is");
      out.push("sent anyway with an explicit incomplete-evidence banner prepended, and the model");
      out.push("is told to name what is missing instead of inferring it.");
    } else {
      out.push("The cause is not present in what you pasted. Nothing was sent.");
      out.push("Supply the evidence named above and run this again, or pass --autopilot to send");
      out.push("anyway with an explicit incomplete-evidence banner.");
    }
  } else if (gate.enforcement === "caution") {
    out.push(heading("3. Proceed with caution"));
    out.push("The cause is present but the case is incomplete. The prompt below is ready to send;");
    out.push("the gaps listed above travel with it.");
  } else {
    out.push(heading("3. Ready to send"));
    out.push("Every required evidence class is present.");
  }

  if (send) {
    out.push(heading("4. What gets sent instead of the dump"));
    out.push(`Original: ~${before.toLocaleString()} tokens    Prepared: ~${after.toLocaleString()} tokens    Removed: ${percent(before, after)}`);
    out.push("Every protected occurrence survives byte-exact; every omission stays retrievable.");
    out.push(`Case: ${prepared.document.caseHandle}`);
    out.push("");
    out.push(promptFor(gate, request, prepared.document.context.preparedText, blocked));
  }

  process.stdout.write(`${out.join("\n")}\n`);
  if (!send) {
    process.exitCode = INSUFFICIENT_EXIT_CODE;
  }
}

function promptFor(gate: EvidenceGate, request: string, preparedText: string, blocked: boolean): string {
  return `${blocked ? cautionBanner(gate) : ""}${request}\n\n${preparedText}`;
}
