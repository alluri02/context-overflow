import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { LocalFileScope } from "@context-overflow/intake";
import { referenceableName } from "./in-scope-files.js";

export interface WorkspaceFileEntry {
  /** Workspace-relative path with forward slashes. */
  readonly path: string;
  /** Source and configuration names are attached; other files are inserted inline. */
  readonly attachable: boolean;
}

export interface WorkspaceFileListing {
  readonly files: WorkspaceFileEntry[];
  readonly truncated: boolean;
}

export const MAX_LISTED_WORKSPACE_FILES = 200;
const MAX_VISITED_ENTRIES = 20_000;
// Dependency, VCS and tool-cache folders are skipped so large repositories stay responsive.
const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  ".git", ".hg", ".svn", "node_modules", "bower_components", ".venv", "venv", "__pycache__",
  ".next", ".nuxt", ".turbo", ".cache", ".gradle", ".idea", ".vs", "dist", "obj",
]);

/**
 * Lists ordinary files under the session workspace, breadth first, whose relative path
 * contains every whitespace-separated query term. Links are never followed.
 */
export async function listWorkspaceFiles(sourceRoot: string, query = ""): Promise<WorkspaceFileListing> {
  const scope = await LocalFileScope.open(sourceRoot);
  const terms = query.toLowerCase().split(/\s+/).filter((term) => term.length > 0);
  const files: WorkspaceFileEntry[] = [];
  const pending = [scope.directory];
  let visited = 0;
  let truncated = false;
  while (pending.length > 0 && !truncated) {
    const directory = pending.shift() as string;
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      visited += 1;
      if (visited > MAX_VISITED_ENTRIES) {
        truncated = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name.toLowerCase())) pending.push(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      const path = relative(scope.directory, absolute).split(sep).join("/");
      const key = path.toLowerCase();
      if (!terms.every((term) => key.includes(term))) continue;
      if (files.length >= MAX_LISTED_WORKSPACE_FILES) {
        truncated = true;
        break;
      }
      files.push({ path, attachable: referenceableName(path) });
    }
  }
  return { files, truncated };
}
