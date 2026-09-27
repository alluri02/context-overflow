import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { sourceLines } from "@context-overflow/core";
import { LocalFileScope, loadSources } from "@context-overflow/intake";

const PASTED_TEXT_NAME = /^pasted-text-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.txt$/i;
const PASTED_TEXT_MENTION = /pasted-text-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.txt/gi;
const ATTACHED_FILE_LABEL = /attached file:/gi;
const ATTACHED_FILE_LABEL_LENGTH = "attached file:".length;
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

interface PastedTextReference {
  readonly start: number;
  readonly end: number;
  readonly path: string;
}

export function stripCopilotHostContext(prompt: string): string {
  return prompt.replace(HOST_CONTEXT_BLOCK, "").trim();
}

function pathKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

// Copilot inserts `Attached file: <label> (<path>)` wherever the caret was, so typed text
// may touch either side of it without whitespace. The pasted-text file name and its closing
// parenthesis end a reference unambiguously, and the nearest label before them starts it.
function referencesOnLine(line: string): PastedTextReference[] {
  const labels = [...line.matchAll(ATTACHED_FILE_LABEL)].map((match) => match.index ?? 0);
  const references: PastedTextReference[] = [];
  let consumed = 0;
  for (const mention of line.matchAll(PASTED_TEXT_MENTION)) {
    const name = mention.index ?? 0;
    const end = name + mention[0].length + 1;
    if (line[end - 1] !== ")") continue;
    const label = labels.findLast((index) => index >= consumed && index < name);
    if (label === undefined) continue;
    let separator = line.indexOf(" (", label + ATTACHED_FILE_LABEL_LENGTH);
    while (separator !== -1 && separator < name) {
      const path = line.slice(separator + 2, end - 1);
      if (isAbsolute(path) && PASTED_TEXT_NAME.test(basename(path))) {
        references.push({ start: label, end, path });
        consumed = end;
        break;
      }
      separator = line.indexOf(" (", separator + 2);
    }
  }
  return references;
}

function referencesIn(prompt: string): string[] {
  const unique = new Map<string, string>();
  for (const line of sourceLines(prompt)) {
    for (const { path } of referencesOnLine(line.text)) unique.set(pathKey(path), path);
  }
  return [...unique.values()];
}

// A label followed by a pasted-text file name that the grammar above rejects means Copilot's
// reference format changed. Passing it through would let the model read the whole paste
// unprepared, so the caller withholds it instead.
function hasUnrecognizedReference(prompt: string): boolean {
  for (const line of sourceLines(prompt)) {
    const label = line.text.search(ATTACHED_FILE_LABEL);
    if (label === -1) continue;
    const references = referencesOnLine(line.text);
    for (const mention of line.text.matchAll(PASTED_TEXT_MENTION)) {
      const name = mention.index ?? 0;
      if (name > label && !references.some(({ start, end }) => start <= name && name < end)) return true;
    }
  }
  return false;
}

function withoutReferences(line: string, references: readonly PastedTextReference[]): string {
  let result = line.slice(0, references[0]?.start ?? line.length);
  references.forEach((reference, index) => {
    const left = result.trimEnd();
    const right = line.slice(reference.end, references[index + 1]?.start ?? line.length).trimStart();
    result = left.length > 0 && right.length > 0 ? `${left} ${right}` : left + right;
  });
  return result;
}

function requestText(prompt: string): string {
  const text = stripCopilotHostContext(prompt);
  let result = "";
  for (const line of sourceLines(text)) {
    const references = referencesOnLine(line.text);
    const kept = references.length === 0 ? line.text : withoutReferences(line.text, references);
    // A line that held only references is removed together with its line break.
    if (references.length > 0 && kept.trim().length === 0) continue;
    result += kept + text.slice(line.end, line.next);
  }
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
export function copilotAttachmentRoot(path: string, copilotHome: string): string | null {
  const directory = dirname(resolve(path));
  if (basename(directory).toLowerCase() !== "attachments") return null;
  const parent = dirname(directory);
  if (pathKey(parent) === pathKey(copilotHome)) return directory;
  return pathKey(dirname(parent)) === pathKey(resolve(copilotHome, "workspaces"))
    && SAFE_DIRECTORY_NAME.test(basename(parent))
    ? directory
    : null;
}

export function defaultCopilotHome(): string {
  return process.env.COPILOT_HOME ?? join(homedir(), ".copilot");
}

export async function expandCopilotPastedTextPrompt(
  prompt: string,
  sessionId: string,
  options: CopilotPastedTextOptions = {},
): Promise<ExpandedCopilotPastedTextPrompt | null> {
  if (hasUnrecognizedReference(prompt)) {
    throw new Error("A pasted-text attachment reference is not in a recognized format.");
  }
  const references = referencesIn(prompt);
  if (references.length === 0) return null;
  if (!SAFE_DIRECTORY_NAME.test(sessionId)) {
    throw new Error("The Copilot session identifier is not safe for local attachment resolution.");
  }
  const copilotHome = options.copilotHome ?? defaultCopilotHome();
  if (!isAbsolute(copilotHome)) {
    throw new Error("COPILOT_HOME must be an absolute local path before pasted-text attachments can be prepared.");
  }
  const attachmentRoot = copilotAttachmentRoot(references[0] as string, copilotHome);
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
