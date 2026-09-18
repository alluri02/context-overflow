import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { sourceLines } from "@context-overflow/core";
import { LocalFileScope, loadSources } from "@context-overflow/intake";

const PASTED_TEXT_NAME = /^pasted-text-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.txt$/i;
const HOST_CONTEXT_BLOCK = /<(canvas-context|system_reminder|current_datetime|copilot_tauri_workspace|copilot_working_context|copilot_artifacts|branch_rename_request|tagged_files)>[\s\S]*?<\/\1>/gi;
const COPILOT_REF = /<copilot-ref\b[^<>\r\n]*\/>/gi;
const COPILOT_REF_AT_START = /^<copilot-ref\b[^<>\r\n]*\/>/i;
const ATTACHED_FILE_DESCRIPTOR = /^attached file:\s+\d+\s+lines?\s+\((.+?\.txt)\)(?=[ \t]*$|[ \t]+[^)\s])/i;
const SAFE_DIRECTORY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

interface PastedTextReference {
  readonly path: string;
  readonly start: number;
  readonly end: number;
}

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
  return prompt.replace(HOST_CONTEXT_BLOCK, "").replace(COPILOT_REF, "").trim();
}

function pathKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function descriptorStart(line: string): number | null {
  let cursor = line.search(/\S/);
  if (cursor === -1) return null;
  if (/^attached file:/i.test(line.slice(cursor))) return cursor;

  let foundReference = false;
  while (true) {
    const reference = COPILOT_REF_AT_START.exec(line.slice(cursor));
    if (reference === null) break;
    foundReference = true;
    cursor += reference[0].length;
    const following = line.slice(cursor).search(/\S/);
    if (following === -1) return null;
    cursor += following;
  }
  return foundReference && /^attached file:/i.test(line.slice(cursor)) ? cursor : null;
}

function referencesIn(prompt: string): PastedTextReference[] {
  const references: PastedTextReference[] = [];
  for (const line of sourceLines(prompt)) {
    const start = descriptorStart(line.text);
    if (start === null) continue;
    const descriptor = ATTACHED_FILE_DESCRIPTOR.exec(line.text.slice(start));
    if (descriptor === null) continue;
    const path = descriptor[1] as string;
    if (!isAbsolute(path) || !PASTED_TEXT_NAME.test(basename(path))) continue;
    references.push({
      path,
      start: line.start + start,
      end: line.start + start + descriptor[0].length,
    });
  }
  return references;
}

function requestText(prompt: string, references: readonly PastedTextReference[]): string {
  const removed: Array<{ start: number; end: number }> = [];
  for (const match of prompt.matchAll(HOST_CONTEXT_BLOCK)) {
    const start = match.index ?? 0;
    removed.push({ start, end: start + match[0].length });
  }
  for (const match of prompt.matchAll(COPILOT_REF)) {
    const start = match.index ?? 0;
    removed.push({ start, end: start + match[0].length });
  }
  for (const reference of references) {
    removed.push({ start: reference.start, end: reference.end });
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
  const parsedReferences = referencesIn(prompt);
  if (parsedReferences.length === 0) return null;
  if (!SAFE_DIRECTORY_NAME.test(sessionId)) {
    throw new Error("The Copilot session identifier is not safe for local attachment resolution.");
  }
  const copilotHome = options.copilotHome ?? process.env.COPILOT_HOME ?? join(homedir(), ".copilot");
  if (!isAbsolute(copilotHome)) {
    throw new Error("COPILOT_HOME must be an absolute local path before pasted-text attachments can be prepared.");
  }
  const references = [...new Map(parsedReferences.map(({ path }) => [pathKey(path), path])).values()];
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
  const request = requestText(prompt, parsedReferences);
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
