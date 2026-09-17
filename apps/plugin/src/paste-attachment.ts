import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { sourceLines } from "@context-overflow/core";
import { LocalFileScope, loadSources } from "@context-overflow/intake";

const PASTED_TEXT_NAME = /^pasted-text-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.txt$/i;
const ATTACHED_FILE_PREFIX = "attached file:";
const HOST_CONTEXT_BLOCK = /<(canvas-context|system_reminder|current_datetime|copilot_tauri_workspace|copilot_working_context|copilot_artifacts|branch_rename_request|tagged_files)>[\s\S]*?<\/\1>/gi;
const SAFE_DIRECTORY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface ExpandedCopilotPastedTextPrompt {
  readonly prompt: string;
  readonly request: string | null;
  readonly sources: readonly CopilotPastedTextSource[];
  readonly sourceCount: number;
  readonly lineCount: number;
}

export interface CopilotPastedTextSource {
  readonly id: string;
  readonly name: string;
  readonly content: string;
}

export interface CopilotPastedTextOptions {
  readonly copilotHome?: string;
}

export function stripCopilotHostContext(prompt: string): string {
  return prompt.replace(HOST_CONTEXT_BLOCK, "").trim();
}

function pathKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function pastedTextPath(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.toLowerCase().startsWith(ATTACHED_FILE_PREFIX) || !trimmed.endsWith(")")) {
    return null;
  }
  let separator = trimmed.indexOf(" (", ATTACHED_FILE_PREFIX.length);
  while (separator !== -1) {
    const candidate = trimmed.slice(separator + 2, -1);
    if (isAbsolute(candidate) && PASTED_TEXT_NAME.test(basename(candidate))) {
      return candidate;
    }
    separator = trimmed.indexOf(" (", separator + 2);
  }
  return null;
}

function referencesIn(prompt: string): string[] {
  const unique = new Map<string, string>();
  for (const line of sourceLines(prompt)) {
    const path = pastedTextPath(line.text);
    if (path !== null) unique.set(pathKey(path), path);
  }
  return [...unique.values()];
}

function requestText(prompt: string): string {
  const removed: Array<{ start: number; end: number }> = [];
  for (const match of prompt.matchAll(HOST_CONTEXT_BLOCK)) {
    const start = match.index ?? 0;
    removed.push({ start, end: start + match[0].length });
  }
  for (const line of sourceLines(prompt)) {
    if (pastedTextPath(line.text) !== null) {
      removed.push({ start: line.start, end: line.next });
    }
  }
  removed.sort((left, right) => left.start - right.start || left.end - right.end);
  let cursor = 0;
  let result = "";
  for (const range of removed) {
    if (range.start < cursor) {
      if (range.end > cursor) cursor = range.end;
      continue;
    }
    result += prompt.slice(cursor, range.start);
    cursor = range.end;
  }
  result += prompt.slice(cursor);
  return result.trim();
}

function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split(/\r\n|\n|\r/).length;
}

export function hasCopilotPastedTextReference(prompt: string): boolean {
  return referencesIn(prompt).length > 0;
}

// Copilot writes a paste to <copilotHome>/workspaces/<copilotSessionId>/attachments, but an
// extension is given the project session id, and the two identifiers differ. The attachment
// directory therefore cannot be derived from the identifier we hold; it is recognized by its
// shape instead, which still confines reads to Copilot's own attachment directories.
function attachmentRootOf(path: string, copilotHome: string): string | null {
  const directory = dirname(resolve(path));
  if (basename(directory).toLowerCase() !== "attachments") return null;
  const parent = dirname(directory);
  if (pathKey(parent) === pathKey(copilotHome)) return directory;
  return pathKey(dirname(parent)) === pathKey(resolve(copilotHome, "workspaces"))
    && SAFE_DIRECTORY_NAME.test(basename(parent))
    ? directory
    : null;
}

export async function expandCopilotPastedTextPrompt(
  prompt: string,
  sessionId: string,
  options: CopilotPastedTextOptions = {},
): Promise<ExpandedCopilotPastedTextPrompt | null> {
  const references = referencesIn(prompt);
  if (references.length === 0) return null;
  if (!SAFE_DIRECTORY_NAME.test(sessionId)) {
    throw new Error("The Copilot session identifier is not safe for local attachment resolution.");
  }
  const copilotHome = options.copilotHome ?? process.env.COPILOT_HOME ?? join(homedir(), ".copilot");
  if (!isAbsolute(copilotHome)) {
    throw new Error("COPILOT_HOME must be an absolute local path before pasted-text attachments can be prepared.");
  }
  const attachmentRoot = attachmentRootOf(references[0] as string, copilotHome);
  if (attachmentRoot === null) {
    throw new Error("A pasted-text attachment is not in a Copilot attachment directory.");
  }
  const names = references.map((path) => {
    if (pathKey(dirname(resolve(path))) !== pathKey(attachmentRoot)) {
      throw new Error("Pasted-text attachments span more than one Copilot attachment directory.");
    }
    return basename(path);
  });
  const sources = names.map((name, index) => ({
    kind: "file" as const,
    id: `chat-paste-attachment-${index + 1}`,
    path: name,
  }));
  const scope = await LocalFileScope.open(attachmentRoot);
  const inputs = await loadSources(sources, process.stdin, { fileScope: scope });
  const request = requestText(prompt);
  const captured = inputs.map(({ id, name, content }) => ({ id, name, content }));
  const content = captured.map((input) => input.content).join("\n\n");
  return {
    prompt: request.length === 0 ? content : `${request}\n\n${content}`,
    request: request.length === 0 ? null : request,
    sources: captured,
    sourceCount: captured.length,
    lineCount: captured.reduce((total, value) => total + countLines(value.content), 0),
  };
}
