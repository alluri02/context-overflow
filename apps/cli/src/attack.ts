import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadPreparedContext, retrieveContent } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import type { PreparedContext } from "@context-overflow/core";

export const ATTACK_VECTORS = [
  "elide-protected-span",
  "rewrite-protected-span",
  "tamper-source-blob",
  "tamper-omission-blob",
  "tamper-case-root",
  "forge-package-record",
] as const;

export type AttackVector = (typeof ATTACK_VECTORS)[number];

export interface AttackResult {
  readonly vector: AttackVector;
  readonly description: string;
  readonly expected: string;
  readonly outcome: "refused" | "accepted" | "not-applicable";
  readonly code: string | null;
  readonly message: string | null;
}

export interface AttackReport {
  readonly kind: "evidence-contract-attack";
  readonly schemaVersion: 1;
  readonly caseHandle: string;
  readonly results: readonly AttackResult[];
  readonly refused: number;
  readonly accepted: number;
  readonly notApplicable: number;
  readonly failClosed: boolean;
}

const DESCRIPTIONS: Readonly<Record<AttackVector, { description: string; expected: string }>> = {
  "elide-protected-span": {
    description: "Compress away a protected evidence occurrence inside the prepared payload, keeping the payload length identical.",
    expected: "Validation refuses: protected evidence must survive byte-exact in the payload it claims to cover.",
  },
  "rewrite-protected-span": {
    description: "Silently rewrite one character of a protected evidence occurrence in the prepared payload.",
    expected: "Validation refuses: the occurrence no longer hashes to its recorded protected bytes.",
  },
  "tamper-source-blob": {
    description: "Flip one byte inside the stored original source blob while leaving its content-addressed name intact.",
    expected: "Retrieval refuses: the stored blob no longer hashes to the handle that names it.",
  },
  "tamper-omission-blob": {
    description: "Flip one byte inside a stored omitted block so a restore would return different bytes.",
    expected: "Retrieval refuses: an omission must return exactly the bytes that were removed.",
  },
  "tamper-case-root": {
    description: "Alter the case root so the package claims a preparation that was never performed.",
    expected: "Loading refuses: the stored root is not the canonical case named by the caller.",
  },
  "forge-package-record": {
    description: "Add a duplicate JSON member to the stored package record.",
    expected: "Loading refuses: the persisted package encoding is noncanonical or duplicated.",
  },
};

const ESCAPE_FREE = /^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/;

function failure(error: unknown): { code: string; message: string } {
  if (error instanceof Error) {
    const code = "code" in error && typeof error.code === "string" ? error.code : error.name;
    return { code, message: error.message };
  }
  return { code: "unknown", message: String(error) };
}

function pickSpan(document: PreparedContext): { content: string; index: number } | null {
  for (const [index, span] of document.context.evidenceManifest.entries()) {
    if (span.content.length >= 8 && ESCAPE_FREE.test(span.content)
      && document.evidenceCoverage[index]?.outputRange != null
      && document.context.preparedText.split(span.content).length === 2) {
      return { content: span.content, index };
    }
  }
  return null;
}

async function replaceInPackage(directory: string, caseHandle: string, needle: string, replacement: string): Promise<boolean> {
  const path = join(directory, "packages", `${caseHandle.slice("blob:sha256:".length)}.json`);
  const raw = await readFile(path, "utf8");
  const position = raw.indexOf(needle);
  if (position < 0 || needle.length !== replacement.length) {
    return false;
  }
  await writeFile(path, `${raw.slice(0, position)}${replacement}${raw.slice(position + needle.length)}`, "utf8");
  return true;
}

async function flipBlobByte(directory: string, handle: string): Promise<boolean> {
  const path = join(directory, "blobs", handle.slice("blob:sha256:".length));
  const bytes = await readFile(path);
  const position = bytes.findIndex((byte) => byte >= 0x21 && byte <= 0x7e);
  if (position < 0) {
    return false;
  }
  bytes[position] = bytes[position] === 0x41 ? 0x42 : 0x41;
  await writeFile(path, bytes);
  return true;
}

async function attempt(run: () => Promise<unknown>): Promise<Pick<AttackResult, "outcome" | "code" | "message">> {
  try {
    await run();
    return { outcome: "accepted", code: null, message: null };
  } catch (error) {
    const { code, message } = failure(error);
    return { outcome: "refused", code, message };
  }
}

async function applyVector(
  vector: AttackVector, directory: string, caseHandle: string, document: PreparedContext,
): Promise<{ applied: boolean; verify: () => Promise<unknown> }> {
  const store = async () => FileSystemStore.open(directory, { create: false });
  const load = async () => loadPreparedContext(await store(), caseHandle);
  if (vector === "elide-protected-span" || vector === "rewrite-protected-span") {
    const span = pickSpan(document);
    if (span === null) {
      return { applied: false, verify: load };
    }
    const replacement = vector === "elide-protected-span"
      ? ".".repeat(span.content.length)
      : `${span.content.slice(0, -1)}${span.content.endsWith("X") ? "Y" : "X"}`;
    return { applied: await replaceInPackage(directory, caseHandle, span.content, replacement), verify: load };
  }
  if (vector === "tamper-source-blob" || vector === "tamper-omission-blob") {
    const omissions = document.mappings.filter((mapping) => mapping.kind === "omitted");
    const handle = vector === "tamper-source-blob"
      ? document.evidenceCoverage[0]?.storage.handle
      : omissions[0]?.kind === "omitted" ? omissions[0].retrievalHandle : undefined;
    if (handle === undefined) {
      return { applied: false, verify: load };
    }
    return {
      applied: await flipBlobByte(directory, handle),
      verify: async () => retrieveContent(await store(), caseHandle, { handle }),
    };
  }
  if (vector === "tamper-case-root") {
    return { applied: await flipBlobByte(directory, caseHandle), verify: load };
  }
  const path = join(directory, "packages", `${caseHandle.slice("blob:sha256:".length)}.json`);
  const raw = await readFile(path, "utf8");
  const marker = '{"schemaVersion":1,';
  if (!raw.startsWith(marker)) {
    return { applied: false, verify: load };
  }
  await writeFile(path, `${marker}"schemaVersion":1,${raw.slice(marker.length)}`, "utf8");
  return { applied: true, verify: load };
}

export interface AttackOptions {
  readonly vectors?: readonly AttackVector[];
  readonly workspace: string;
}

// Every vector runs against a private copy so a real local case is never damaged.
export async function runAttacks(sourceDirectory: string, caseHandle: string, options: AttackOptions): Promise<AttackReport> {
  const original = await FileSystemStore.open(sourceDirectory, { create: false });
  const { document } = await loadPreparedContext(original, caseHandle);
  const vectors = options.vectors ?? ATTACK_VECTORS;
  const results: AttackResult[] = [];
  for (const [index, vector] of vectors.entries()) {
    const directory = join(options.workspace, `attack-${index}`);
    await cp(sourceDirectory, directory, { recursive: true });
    const { applied, verify } = await applyVector(vector, directory, caseHandle, document);
    const meta = DESCRIPTIONS[vector];
    if (!applied) {
      results.push({
        vector, description: meta.description, expected: meta.expected, outcome: "not-applicable",
        code: null, message: "This case has no target for this vector; nothing was accepted.",
      });
      continue;
    }
    results.push({ vector, description: meta.description, expected: meta.expected, ...await attempt(verify) });
  }
  const refused = results.filter((result) => result.outcome === "refused").length;
  const accepted = results.filter((result) => result.outcome === "accepted").length;
  return {
    kind: "evidence-contract-attack", schemaVersion: 1, caseHandle, results,
    refused, accepted, notApplicable: results.length - refused - accepted,
    failClosed: accepted === 0,
  };
}

export function formatAttackReport(report: AttackReport): string {
  return [
    `Evidence contract under attack: ${report.caseHandle}`,
    "",
    ...report.results.flatMap((result) => [
      `${result.outcome === "refused" ? "REFUSED     " : result.outcome === "accepted" ? "ACCEPTED !!!" : "N/A         "} ${result.vector}`,
      `             attack:   ${result.description}`,
      `             contract: ${result.expected}`,
      `             result:   ${result.code === null ? result.message ?? "" : `[${result.code}] ${result.message ?? ""}`}`,
      "",
    ]),
    report.failClosed
      ? `Fail-closed: ${report.refused} refused, ${report.notApplicable} not applicable, 0 accepted. No tampered case was ever returned as success.`
      : `FAIL-OPEN: ${report.accepted} tampered case(s) were accepted. This is a defect, not a demonstration.`,
    "",
  ].join("\n");
}

export async function attackCommand(args: string[]): Promise<void> {
  const { parseArgs } = await import("node:util");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { InputError } = await import("./input.js");
  const { values, tokens } = parseArgs({
    args,
    options: { store: { type: "string" }, case: { type: "string" }, vector: { type: "string", multiple: true }, json: { type: "boolean" } },
    strict: true,
    tokens: true,
  });
  for (const name of ["store", "case", "json"]) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new InputError("invalid-input", `Provide --${name} only once.`);
    }
  }
  if (typeof values["case"] !== "string") {
    throw new InputError("invalid-input", "attack requires the independently saved --case handle of the case to attack.");
  }
  const selected = Array.isArray(values["vector"]) ? values["vector"] : undefined;
  for (const vector of selected ?? []) {
    if (!ATTACK_VECTORS.includes(vector as AttackVector)) {
      throw new InputError("invalid-input", `Unknown attack vector "${vector}". Choose from: ${ATTACK_VECTORS.join(", ")}.`);
    }
  }
  const workspace = await mkdtemp(join(tmpdir(), "context-overflow-attack-"));
  try {
    const report = await runAttacks(typeof values["store"] === "string" ? values["store"] : ".context-overflow", values["case"], {
      workspace,
      ...(selected === undefined ? {} : { vectors: selected as AttackVector[] }),
    });
    process.stdout.write(values["json"] === true ? `${JSON.stringify(report, null, 2)}\n` : formatAttackReport(report));
    if (!report.failClosed) {
      process.exitCode = 1;
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}
