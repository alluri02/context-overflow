import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compareSufficiency, countTokens, formatSufficiency, utf8EstimateTokenizer } from "@context-overflow/core";
import type { SufficiencyReport } from "@context-overflow/core";
import { caseFileReplayPrompt, diffCaseFiles, exportCaseFile, renderIssueBody, verifyCaseFile } from "@context-overflow/casefile";
import type { CaseFile } from "@context-overflow/casefile";
import { ingest } from "@context-overflow/intake";
import { prepareContext } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import { createReceiptSummary, startReview } from "@context-overflow/review";
import type { LegacyReceiptSummary } from "@context-overflow/review";
import { formatAttackReport, runAttacks } from "./attack.js";
import type { AttackReport } from "./attack.js";
import { InputError } from "./input.js";

const RULE = "-".repeat(78);

interface Stage {
  readonly summary: LegacyReceiptSummary;
  readonly caseFile: CaseFile;
  readonly replayTokens: number;
}

function heading(step: number, title: string): string {
  return `\n${RULE}\n${step}. ${title}\n${RULE}\n`;
}

function sufficiencyBlock(report: SufficiencyReport): string {
  return `${formatSufficiency(report)}\n`;
}

async function prepareStage(
  directory: string, label: string, files: readonly { id: string; path: string }[], question: string, producedAt: string,
): Promise<Stage> {
  const intake = await ingest({
    sources: files.map((file) => ({ kind: "file" as const, id: file.id, path: file.path })),
    request: question,
    intent: "diagnose",
  });
  const store = await FileSystemStore.open(join(directory, label), { create: true });
  const prepared = await prepareContext(intake, store);
  const summary = createReceiptSummary(await startReview(store, prepared.caseHandle));
  if (summary.schemaVersion !== 1) {
    throw new InputError("invalid-input", "The legacy demo preparation unexpectedly opened a pipeline review.");
  }
  const caseFile = await exportCaseFile(store, prepared.caseHandle, { producedAt });
  return {
    summary,
    caseFile,
    replayTokens: countTokens(caseFileReplayPrompt(caseFile), utf8EstimateTokenizer).count,
  };
}

export async function demoCommand(args: string[]): Promise<void> {
  const { values, tokens } = parseArgs({
    args,
    options: { out: { type: "string" }, json: { type: "boolean" }, "keep-workspace": { type: "boolean" } },
    strict: true,
    tokens: true,
  });
  for (const name of ["out", "json", "keep-workspace"]) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new InputError("invalid-input", `Provide --${name} only once.`);
    }
  }
  const { demoScenario } = await import("@context-overflow/eval");
  const scenario = demoScenario();
  const workspace = typeof values["out"] === "string"
    ? resolve(values["out"])
    : await mkdtemp(join(tmpdir(), "context-overflow-demo-"));
  await mkdir(workspace, { recursive: true });
  const keep = values["keep-workspace"] === true || typeof values["out"] === "string";
  const producedAt = "2026-02-11T04:00:00.000Z";
  const write = (text: string): void => { if (values["json"] !== true) process.stdout.write(text); };

  try {
    const dumpPath = join(workspace, scenario.dump.filename);
    const testsPath = join(workspace, scenario.tests.filename);
    const missingPath = join(workspace, scenario.missing.filename);
    await writeFile(dumpPath, scenario.dump.text, "utf8");
    await writeFile(testsPath, scenario.tests.text, "utf8");
    const dumpTokens = countTokens(scenario.dump.text, utf8EstimateTokenizer).count;

    write(heading(1, "A real failure dump lands in your lap"));
    write([
      `Artifacts: ${scenario.dump.filename}, ${scenario.tests.filename}`,
      `Size: ${Buffer.byteLength(scenario.dump.text, "utf8").toLocaleString("en-US")} UTF-8 bytes, ${scenario.dump.text.split("\n").length.toLocaleString("en-US")} lines, ~${dumpTokens.toLocaleString("en-US")} estimated tokens.`,
      `Question: ${scenario.question}`,
      "",
    ].join("\n"));

    const baseline = scenario.recorded.find((answer) => answer.side === "raw-dump");
    const prepared = scenario.recorded.find((answer) => answer.side === "prepared-case");
    if (baseline === undefined || prepared === undefined) {
      throw new InputError("invalid-input", "The bundled scenario is missing a recorded answer.");
    }

    write(heading(2, "Baseline: a frontier model answers from the whole dump"));
    write([
      `Recorded answer (${baseline.recordingSource}):`, "",
      baseline.text, "",
      `Verdict: ${baseline.verdict.toUpperCase()}. It blamed the red herring.`,
      `Red herring: ${scenario.redHerring}`,
      `True cause:  ${scenario.trueCause}`,
      "The model was confident. Nothing in the raw dump told anyone the cause was missing.",
      "",
    ].join("\n"));

    const before = await prepareStage(workspace, "case-before", [
      { id: scenario.dump.id, path: dumpPath }, { id: scenario.tests.id, path: testsPath },
    ], scenario.question, producedAt);
    write(heading(3, "Context Overflow scores the evidence instead of the tokens"));
    write(sufficiencyBlock(before.summary.gate.sufficiency));
    write(`\nGate: ${before.summary.gate.decision}.\n`);
    write(`Rendered payload: ${before.summary.tokenChange.before.count.toLocaleString("en-US")} -> ${before.summary.tokenChange.after.count.toLocaleString("en-US")} estimated tokens.\n`);
    write("The unrecognized worker log is never reduced at all; only the recognized test output is.\n");
    write("It refuses to say the cause is here, and it names the missing evidence that would contain it.\n");

    write(heading(4, "Supply the one piece of evidence it named"));
    const named = before.summary.gate.sufficiency.namedButAbsent.find((entry) => entry.basename === scenario.missing.filename.toLowerCase());
    write(`Named but absent: ${named?.reference ?? scenario.missing.filename}\n`);
    await writeFile(missingPath, scenario.missing.text, "utf8");
    const after = await prepareStage(workspace, "case-after", [
      { id: scenario.dump.id, path: dumpPath }, { id: scenario.tests.id, path: testsPath },
      { id: scenario.missing.id, path: missingPath },
    ], scenario.question, producedAt);
    write(sufficiencyBlock(after.summary.gate.sufficiency));
    const delta = compareSufficiency(before.summary.gate.sufficiency, after.summary.gate.sufficiency);
    write(`\nSufficiency ${delta.before}% -> ${delta.after}% (${delta.delta >= 0 ? "+" : ""}${delta.delta}). Resolved: ${delta.resolved.join(", ") || "none"}.\n`);
    write(`Supplied by that one fetch: ${delta.suppliedReferences.join(", ") || "none"}.\n`);

    write(heading(5, "Same model, same question, prepared case"));
    write([
      `Recorded answer (${prepared.recordingSource}):`, "",
      prepared.text, "",
      `Verdict: ${prepared.verdict.toUpperCase()}. Cited evidence classes: ${prepared.citations.join(", ")}.`,
      `The case file that carries it is ~${after.replayTokens.toLocaleString("en-US")} estimated tokens instead of ~${dumpTokens.toLocaleString("en-US")}.`,
      "That is not compression. It is the evidence, with provenance, that the dump never isolated.",
      "",
    ].join("\n"));

    write(heading(6, "Attack the evidence contract"));
    const attackWorkspace = join(workspace, "attacks");
    await mkdir(attackWorkspace, { recursive: true });
    const attack: AttackReport = await runAttacks(join(workspace, "case-after"), after.summary.binding.caseHandle, { workspace: attackWorkspace });
    write(formatAttackReport(attack));

    write(heading(7, "Ship the case file, not the log dump"));
    const caseFilePath = join(workspace, "batch-88213.case.json");
    const issuePath = join(workspace, "batch-88213.issue.md");
    await writeFile(caseFilePath, `${JSON.stringify(after.caseFile, null, 2)}\n`, "utf8");
    await writeFile(issuePath, renderIssueBody(after.caseFile, { attachmentName: "batch-88213.case.json" }), "utf8");
    const verified = verifyCaseFile(after.caseFile);
    const diff = diffCaseFiles(before.caseFile, after.caseFile);
    write([
      `Case file: ${caseFilePath}`,
      `Issue body: ${issuePath}`,
      `Body digest: ${after.caseFile.bodyDigest}`,
      `Replay prompt digest: ${after.caseFile.replayPromptHash}`,
      `Verification checks passed: ${verified.checks.map((check) => check.name).join(", ")}.`,
      `Diff against the first attempt: ${diff.from.percent}% -> ${diff.to.percent}%, resolved ${diff.resolvedRequirements.join(", ") || "none"}, sources added ${diff.addedSources.join(", ") || "none"}.`,
      "Any agent, any model, later: context-overflow casefile replay batch-88213.case.json",
      "",
    ].join("\n"));

    write(heading(8, "The point"));
    write("A stronger model cannot compensate for missing evidence.\n\n");

    if (values["json"] === true) {
      process.stdout.write(`${JSON.stringify({
        kind: "context-overflow-demo", schemaVersion: 1, scenario: scenario.version, workspace,
        dump: { bytes: Buffer.byteLength(scenario.dump.text, "utf8"), tokens: dumpTokens },
        baseline: { verdict: baseline.verdict, claim: baseline.claim },
        preparedAnswer: { verdict: prepared.verdict, claim: prepared.claim },
        sufficiency: { before: delta.before, after: delta.after, delta: delta.delta, resolved: delta.resolved, supplied: delta.suppliedReferences },
        namedButAbsent: before.summary.gate.sufficiency.namedButAbsent.map((entry) => entry.reference),
        gate: { before: before.summary.gate.decision, after: after.summary.gate.decision },
        replayTokens: after.replayTokens,
        attack: { failClosed: attack.failClosed, refused: attack.refused, accepted: attack.accepted, notApplicable: attack.notApplicable },
        caseFile: { path: caseFilePath, bodyDigest: after.caseFile.bodyDigest, replayPromptHash: after.caseFile.replayPromptHash },
        issueBody: issuePath,
      }, null, 2)}\n`);
    }
    if (!attack.failClosed) {
      process.exitCode = 1;
    }
  } finally {
    if (!keep) {
      await rm(workspace, { recursive: true, force: true });
    }
  }
}
