import { randomUUID } from "node:crypto";
import { link, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { LocalFileScope, InputError, readSource } from "@context-overflow/intake";
import { EvaluationError } from "./contracts.js";

export function ioCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function checkName(name: string): void {
  if (!/^[a-z0-9-]+\.(?:json|md)$/.test(name)) {
    throw new EvaluationError("invalid-local-record", "Evaluation record names are fixed local basenames, not input paths.");
  }
}

export async function readLocal(scope: LocalFileScope, name: string, limit = 2 * 1024 * 1024): Promise<string | null> {
  checkName(name);
  try {
    return (await readSource({ kind: "file", id: "evaluation-record", path: name }, limit, undefined, { fileScope: scope })).content;
  } catch (error) {
    if (error instanceof InputError && error.code === "missing-input") return null;
    throw error;
  }
}

export async function writeExclusive(scope: LocalFileScope, name: string, text: string): Promise<boolean> {
  checkName(name);
  await scope.check();
  const temporary = join(scope.directory, `pending-${randomUUID()}.json`);
  const file = await open(temporary, "wx", 0o600);
  let published = false;
  // Publish a complete, fsynced reservation atomically before provider startup.
  // Once linked, it is never removed, even if later steps fail or are cancelled.
  try {
    try {
      await file.writeFile(text, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await scope.check();
    try {
      await link(temporary, join(scope.directory, name));
      published = true;
    } catch (error) {
      if (ioCode(error) !== "EEXIST") throw error;
    }
  } finally {
    await unlink(temporary);
  }
  if (!published) return false;
  if (process.platform !== "win32") {
    const directory = await open(scope.directory, "r");
    try { await directory.sync(); } finally { await directory.close(); }
  }
  await scope.check();
  if (await readLocal(scope, name) !== text) {
    throw new EvaluationError("local-record-changed", "A local evaluation record changed during durable publication. No call may proceed.");
  }
  return true;
}

export function parseLocal(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new EvaluationError("invalid-local-record", "A durable evaluation record is incomplete or corrupt. No automatic repair or retry is allowed.", { cause: error });
  }
}
