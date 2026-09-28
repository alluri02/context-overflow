import { readdir } from "node:fs/promises";
import {
  basename,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { hashText, type IntakeOutput } from "@context-overflow/core";
import type { LocalFileScope } from "@context-overflow/intake";
import type {
  PrimarySourceResolverPort,
  PrimarySourceResolverInput,
} from "@context-overflow/review";

interface DiagnosticReference {
  readonly path: string;
  readonly evidenceIds: readonly string[];
}

const MAX_WORKSPACE_ENTRIES = 50_000;

function primaryReference(input: PrimarySourceResolverInput): DiagnosticReference | null {
  for (const text of [...input.frames, ...input.messages]) {
    const path = /([A-Za-z0-9_.:\\/-]+\.[A-Za-z0-9]+)(?::\d+|\(\d+)/.exec(text)?.[1];
    if (path !== undefined) {
      return { path, evidenceIds: input.diagnosticEvidenceIds };
    }
  }
  return null;
}

function intakeSourcePath(source: IntakeOutput["sources"][number]): string {
  const metadataPath = source.artifact.metadata.path;
  return typeof metadataPath === "string" && metadataPath.length > 0
    ? metadataPath
    : source.artifact.name;
}

function intakeCandidates(intake: IntakeOutput, reference: string): string[] {
  const target = basename(reference.replaceAll("\\", "/")).toLowerCase();
  return [...new Map(intake.sources.flatMap((source) => {
    const path = intakeSourcePath(source);
    return basename(path.replaceAll("\\", "/")).toLowerCase() === target
      ? [[JSON.stringify([pathKey(path), source.artifact.hash]), path] as const]
      : [];
  })).values()];
}

function pathKey(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

async function directWorkspaceCandidate(
  workspace: LocalFileScope,
  reference: string,
): Promise<string | null> {
  const absolute = isAbsolute(reference) ? resolve(reference) : null;
  const normalized = reference.replaceAll("/", sep);
  const locator = absolute === null
    ? normalized.startsWith(`.${sep}`) ? normalized.slice(2) : normalized
    : relative(workspace.directory, absolute);
  try {
    const selected = await workspace.file(locator);
    return relative(workspace.directory, selected.path);
  } catch {
    return null;
  }
}

async function basenameWorkspaceCandidates(
  workspace: LocalFileScope,
  reference: string,
  signal: AbortSignal,
): Promise<{ readonly paths: readonly string[]; readonly exhausted: boolean }> {
  const target = basename(reference.replaceAll("\\", "/")).toLowerCase();
  const found: string[] = [];
  const pending = [workspace.directory];
  let cursor = 0;
  let visited = 0;
  await workspace.check();
  while (cursor < pending.length && found.length < 2 && visited < MAX_WORKSPACE_ENTRIES) {
    signal.throwIfAborted();
    const directory = pending[cursor++]!;
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      visited += 1;
      if (entry.isSymbolicLink()) continue;
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        if (![
          ".git",
          ".context-overflow",
          ".venv",
          "bin",
          "build",
          "dist",
          "node_modules",
          "obj",
          "target",
        ].includes(entry.name)) {
          pending.push(path);
        }
      } else if (entry.isFile() && entry.name.toLowerCase() === target) {
        const locator = relative(workspace.directory, path);
        try {
          await workspace.file(locator);
          found.push(locator);
        } catch {
          // Ignore entries that fail the pinned workspace identity check.
        }
      }
      if (found.length >= 2 || visited >= MAX_WORKSPACE_ENTRIES) break;
    }
  }
  return {
    paths: found,
    exhausted: cursor < pending.length || visited >= MAX_WORKSPACE_ENTRIES,
  };
}

export function createConfiguredSourceResolver(
  intake: IntakeOutput,
  workspace?: LocalFileScope,
): PrimarySourceResolverPort {
  const basenameCache = new Map<string, Promise<{
    readonly paths: readonly string[];
    readonly exhausted: boolean;
  }>>();
  return {
    id: "configured-source-resolver",
    version: "configured-source-resolver-v2",
    async resolve(input, signal) {
      signal.throwIfAborted();
      const reference = primaryReference(input);
      if (reference === null) return null;
      const suppliedCandidates = intakeCandidates(intake, reference.path);
      if (suppliedCandidates.length > 1) return null;
      if (suppliedCandidates.length === 1) {
        return resolutionFor(intake, input, reference, suppliedCandidates[0]!, workspace);
      }
      if (workspace === undefined) return null;
      const hasDirectory = /[\\/]/.test(reference.path);
      const direct = hasDirectory
        ? await directWorkspaceCandidate(workspace, reference.path)
        : null;
      let candidates: readonly string[];
      if (direct !== null) {
        candidates = [direct];
      } else {
        const cacheKey = basename(reference.path.replaceAll("\\", "/")).toLowerCase();
        let search = basenameCache.get(cacheKey);
        if (search === undefined) {
          search = basenameWorkspaceCandidates(workspace, reference.path, signal);
          basenameCache.set(cacheKey, search);
        }
        const result = await search;
        if (result.exhausted) return null;
        candidates = result.paths;
      }
      if (candidates.length !== 1) return null;
      return resolutionFor(intake, input, reference, candidates[0]!, workspace);
    },
  };
}

function resolutionFor(
  intake: IntakeOutput,
  input: PrimarySourceResolverInput,
  reference: DiagnosticReference,
  sourcePath: string,
  workspace?: LocalFileScope,
): Awaited<ReturnType<PrimarySourceResolverPort["resolve"]>> {
  const symbol = input.frames.flatMap((frame) => {
    const match = /\bat\s+([A-Za-z_$][\w$]*)\s*\(/.exec(frame);
    return match?.[1] === undefined ? [] : [match[1]];
  })[0] ?? null;
  return {
    failureId: input.failureId,
    candidates: 1,
    sourcePath,
    symbol,
    range: null,
    exists: true,
    diagnosticEvidenceIds: [...new Set(reference.evidenceIds)],
    authorizationScopeDigest: hashText(JSON.stringify(
      {
        workspace: workspace?.directory ?? null,
        sources: intake.sources.map(({ artifact: source }) => ({
          id: source.id,
          hash: source.hash,
        })),
      },
    )),
  };
}
