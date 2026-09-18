import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  caseFileReplayPrompt, diffCaseFiles, exportCaseFile, readCaseFile, recheckEvidenceClasses,
  renderDiff, renderIssueBody, verifyCaseFile,
} from "@context-overflow/casefile";
import type { CaseFile } from "@context-overflow/casefile";
import { FileSystemStore } from "@context-overflow/retrieval";
import { InputError } from "./input.js";

const ACTIONS = ["export", "verify", "diff", "issue", "replay"] as const;
type Action = (typeof ACTIONS)[number];

function score(file: CaseFile): { percent: number | null; verdict: string } {
  return file.schemaVersion === 3
    ? { percent: file.evidenceCoverage.coverage, verdict: file.evidenceCoverage.verdict }
    : { percent: file.sufficiency.percent, verdict: file.sufficiency.verdict };
}

function parse(args: string[], names: readonly string[]) {
  const options: Record<string, { type: "boolean" } | { type: "string" }> = {};
  for (const name of names) {
    options[name] = { type: name === "json" ? "boolean" : "string" };
  }
  const { values, positionals, tokens } = parseArgs({ args, options, allowPositionals: true, strict: true, tokens: true });
  for (const name of names) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new InputError("invalid-input", `Provide --${name} only once.`);
    }
  }
  return { values, positionals };
}

async function loadFile(path: string | undefined, label: string): Promise<CaseFile> {
  if (path === undefined || path.length === 0) {
    throw new InputError("invalid-input", `Provide the ${label} case file path.`);
  }
  return readCaseFile(await readFile(path));
}

export async function caseFileCommand(args: string[]): Promise<void> {
  const action = args[0] as Action | undefined;
  if (action === undefined || !ACTIONS.includes(action)) {
    throw new InputError("invalid-input", `casefile requires one action: ${ACTIONS.join(", ")}.`);
  }
  const rest = args.slice(1);
  if (action === "export") {
    const { values } = parse(rest, ["store", "case", "out", "json"]);
    const anchor = typeof values["case"] === "string" ? values["case"] : undefined;
    if (anchor === undefined) {
      throw new InputError("invalid-input", "casefile export requires the independently saved --case handle.");
    }
    const directory = typeof values["store"] === "string" ? values["store"] : ".context-overflow";
    const store = await FileSystemStore.open(directory, { create: false });
    const file = await exportCaseFile(store, anchor);
    const encoded = `${JSON.stringify(file, null, 2)}\n`;
    const out = typeof values["out"] === "string" ? values["out"] : undefined;
    if (out !== undefined) {
      await writeFile(out, encoded, "utf8");
      process.stdout.write(`${JSON.stringify({
        kind: "case-file-exported", path: out, caseHandle: file.binding.caseHandle,
        bodyDigest: file.bodyDigest, replayPromptHash: file.replayPromptHash,
        evidenceCoveragePercent: score(file).percent, verdict: score(file).verdict,
        gate: file.gate.decision, evidence: file.evidence.length, omissions: file.omissions.length,
        utf8Bytes: Buffer.byteLength(encoded, "utf8"),
      }, null, 2)}\n`);
      return;
    }
    process.stdout.write(encoded);
    return;
  }
  if (action === "verify") {
    const { values, positionals } = parse(rest, ["json"]);
    const file = await loadFile(positionals[0], "");
    const verified = verifyCaseFile(file);
    const recheck = recheckEvidenceClasses(verified.file);
    if (values["json"] === true) {
      process.stdout.write(`${JSON.stringify({ kind: "case-file-verified", checks: verified.checks, recheck }, null, 2)}\n`);
      return;
    }
    process.stdout.write([
      `Case file verified: ${verified.file.binding.caseHandle}`,
      ...verified.checks.map((check) => `  + ${check.name}`),
      ...recheck.map((entry) => `  ${entry.agrees ? "+" : "!"} recomputed ${entry.id}: recorded ${entry.recorded}, recomputed ${entry.recomputed}`),
      `Evidence Coverage: ${score(verified.file).percent}% (${score(verified.file).verdict}); gate ${verified.file.gate.decision}.`,
      "Causal-chain and implicated-source coverage depend on complete source text, which a case file deliberately does not carry.",
      "",
    ].join("\n"));
    return;
  }
  if (action === "diff") {
    const { values, positionals } = parse(rest, ["json"]);
    const from = await loadFile(positionals[0], "earlier");
    const to = await loadFile(positionals[1], "later");
    verifyCaseFile(from);
    verifyCaseFile(to);
    const diff = diffCaseFiles(from, to);
    process.stdout.write(values["json"] === true ? `${JSON.stringify({ kind: "case-file-diff", ...diff }, null, 2)}\n` : renderDiff(diff));
    return;
  }
  if (action === "issue") {
    const { values, positionals } = parse(rest, ["out", "attachment"]);
    const file = await loadFile(positionals[0], "");
    verifyCaseFile(file);
    const attachment = typeof values["attachment"] === "string" ? values["attachment"] : positionals[0];
    const body = renderIssueBody(file, ...(attachment === undefined ? [] : [{ attachmentName: attachment }]));
    const out = typeof values["out"] === "string" ? values["out"] : undefined;
    if (out !== undefined) {
      await writeFile(out, body, "utf8");
      process.stdout.write(`Issue body written to ${out}. Attach the case file itself so the report stays verifiable.\n`);
      return;
    }
    process.stdout.write(body);
    return;
  }
  const { positionals } = parse(rest, []);
  const file = await loadFile(positionals[0], "");
  verifyCaseFile(file);
  process.stdout.write(caseFileReplayPrompt(file));
}
