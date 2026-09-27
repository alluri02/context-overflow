import { basename, extname, isAbsolute, relative, resolve } from "node:path";
import { classifyArtifact } from "@context-overflow/classifiers";
import { hashText, sourceLines } from "@context-overflow/core";
import { LocalFileScope, loadSources } from "@context-overflow/intake";
import { copilotAttachmentRoot } from "./paste-attachment.js";

export type InScopeFileKind = "attachment" | "workspace";

/** A file the user put in scope with Copilot's "+" control, as named by the submitted prompt. */
export interface InScopeFileReference {
  readonly kind: InScopeFileKind;
  readonly path: string;
  readonly displayName: string;
}

export interface InScopeFileRecord {
  readonly kind: InScopeFileKind;
  readonly path: string;
  readonly displayName: string;
  readonly hash: string;
  readonly firstLine: number;
  readonly lastLine: number;
  /** Set for files picked in the review panel, which are attached rather than pasted. */
  readonly origin?: "canvas" | undefined;
  /** A panel file whose whole content was also pasted; the copy became a reference, as with "+". */
  readonly pastedCopy?: true | undefined;
}

export interface InScopeFile extends InScopeFileRecord {
  readonly content: string;
}

export interface InScopeCopy {
  readonly file: InScopeFile;
  readonly start: number;
  readonly end: number;
}

export interface InScopeLoadOptions {
  readonly copilotHome?: string;
  readonly sourceRoot?: string;
}

export const MAX_IN_SCOPE_FILES = 16;
const MIN_REFERENCE_CHARACTERS = 40;
const ATTACHED_FILE_LABEL = /attached file:/gi;
const ATTACHED_FILE_LABEL_LENGTH = "attached file:".length;
const ATTACHMENT_FILE_NAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-(.+)$/i;
const COPILOT_REF = /<copilot-ref\b([^>]*?)\/?>/gi;
const TAGGED_FILES = /<tagged_files>([\s\S]*?)<\/tagged_files>/gi;
const TAGGED_ENTRY = /^\s*\*\s+(.+?)\s+\(\d+\s+lines?\)\s*$/i;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})[^`~]*$/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
// Diagnostic captures stay inline even when attached: the reducer shrinks them, while a
// reference would make the model read the whole unreduced file.
const DIAGNOSTIC_TYPES: ReadonlySet<string> = new Set(["test-output", "build-output", "stack-trace", "log"]);
const REFERENCE_BASENAMES: ReadonlySet<string> = new Set(["dockerfile", "makefile", "jenkinsfile", "gemfile", "rakefile"]);
const REFERENCE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte",
  ".py", ".rb", ".go", ".rs", ".java", ".kt", ".kts", ".scala", ".groovy", ".gradle",
  ".cs", ".fs", ".vb", ".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh", ".m", ".mm",
  ".swift", ".php", ".pl", ".pm", ".lua", ".r", ".dart", ".sql", ".proto", ".graphql",
  ".sh", ".bash", ".zsh", ".ps1", ".psm1", ".bat", ".cmd",
  ".json", ".jsonc", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".xml",
  ".html", ".htm", ".css", ".scss", ".less", ".md", ".rst", ".tf",
]);

function pathKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function decodeAttribute(value: string): string {
  const entities: Readonly<Record<string, string>> = { quot: "\"", amp: "&", lt: "<", gt: ">", "#39": "'", apos: "'" };
  return value.replace(/&(quot|amp|lt|gt|#39|apos);/g, (_, entity: string) => entities[entity] ?? "");
}

function attribute(attributes: string, name: string): string | null {
  const value = new RegExp(`(?:^|\\s)${name}="([^"]*)"`, "i").exec(attributes)?.[1];
  return value === undefined ? null : decodeAttribute(value).trim();
}

// Copilot writes `Attached file: <name> (<attachments>\<uuid>-<name>)` inline among typed
// text. The copied file name repeats the label, which ends the path even when either one
// contains spaces or parentheses.
function attachmentReferencesOnLine(line: string): InScopeFileReference[] {
  const found: InScopeFileReference[] = [];
  for (const match of line.matchAll(ATTACHED_FILE_LABEL)) {
    const labelStart = (match.index ?? 0) + ATTACHED_FILE_LABEL_LENGTH;
    let separator = line.indexOf(" (", labelStart);
    while (separator !== -1) {
      const label = line.slice(labelStart, separator).trim();
      const suffix = `-${label})`;
      const close = label.length === 0 ? -1 : line.indexOf(suffix, separator + 2);
      if (close !== -1) {
        const path = line.slice(separator + 2, close + suffix.length - 1);
        if (isAbsolute(path) && ATTACHMENT_FILE_NAME.exec(basename(path))?.[1] === label) {
          found.push({ kind: "attachment", path, displayName: label });
          break;
        }
      }
      separator = line.indexOf(" (", separator + 2);
    }
  }
  return found;
}

export function findInScopeFileReferences(prompt: string): InScopeFileReference[] {
  const found: InScopeFileReference[] = [];
  for (const line of sourceLines(prompt)) found.push(...attachmentReferencesOnLine(line.text));
  for (const match of prompt.matchAll(COPILOT_REF)) {
    const attributes = match[1] ?? "";
    const target = attribute(attributes, "target-id");
    if (attribute(attributes, "kind")?.toLowerCase() !== "file" || target === null || target.length === 0) continue;
    found.push({ kind: "workspace", path: target, displayName: attribute(attributes, "label") || target });
  }
  for (const block of prompt.matchAll(TAGGED_FILES)) {
    for (const line of (block[1] ?? "").split(/\r\n|\n|\r/)) {
      const path = TAGGED_ENTRY.exec(line)?.[1]?.trim();
      if (path === undefined || !isAbsolute(path) || /^pasted-text-/i.test(basename(path))) continue;
      const attached = ATTACHMENT_FILE_NAME.exec(basename(path))?.[1];
      found.push(attached === undefined
        ? { kind: "workspace", path, displayName: basename(path) }
        : { kind: "attachment", path, displayName: attached });
    }
  }
  const unique = new Map<string, InScopeFileReference>();
  for (const reference of found) {
    const location = isAbsolute(reference.path)
      ? pathKey(reference.path)
      : reference.path.replaceAll("\\", "/").toLowerCase();
    const key = `${reference.kind}:${location}`;
    if (!unique.has(key)) unique.set(key, reference);
  }
  return [...unique.values()].slice(0, MAX_IN_SCOPE_FILES);
}

export function referenceableName(name: string): boolean {
  const base = name.replaceAll("\\", "/").split("/").at(-1)?.toLowerCase() ?? "";
  return REFERENCE_BASENAMES.has(base) || REFERENCE_EXTENSIONS.has(extname(base));
}

function significantLines(content: string): { lines: string[]; firstLine: number; lastLine: number } | null {
  const all = content.split(/\r\n|\n|\r/).map((line) => line.trimEnd());
  const first = all.findIndex((line) => line.length > 0);
  if (first === -1) return null;
  let last = all.length - 1;
  while (last > first && (all[last] ?? "").length === 0) last -= 1;
  const lines = all.slice(first, last + 1);
  if (lines.filter((line) => line.length > 0).length < 2 || lines.join("\n").length < MIN_REFERENCE_CHARACTERS) {
    return null;
  }
  return { lines, firstLine: first + 1, lastLine: last + 1 };
}

function inScopeFile(kind: InScopeFileKind, path: string, displayName: string, content: string): InScopeFile | null {
  if (classifyArtifact(content).candidates.some(({ type }) => DIAGNOSTIC_TYPES.has(type))) return null;
  const lines = significantLines(content);
  if (lines === null) return null;
  return {
    kind,
    path,
    displayName,
    hash: hashText(content),
    firstLine: lines.firstLine,
    lastLine: lines.lastLine,
    content,
  };
}

async function readScoped(scope: LocalFileScope, locator: string): Promise<string> {
  const [input] = await loadSources([{ kind: "file", id: "in-scope-file", path: locator }], process.stdin, { fileScope: scope });
  if (input === undefined) throw new Error("The in-scope file could not be read.");
  return input.content;
}

async function loadReference(
  reference: InScopeFileReference,
  options: InScopeLoadOptions,
  workspace: () => Promise<LocalFileScope | null>,
): Promise<InScopeFile | null> {
  if (reference.kind === "attachment") {
    const copilotHome = options.copilotHome;
    if (copilotHome === undefined || !isAbsolute(copilotHome) || !isAbsolute(reference.path)
      || !referenceableName(reference.displayName)) {
      return null;
    }
    const root = copilotAttachmentRoot(reference.path, copilotHome);
    if (root === null) return null;
    const scope = await LocalFileScope.open(root);
    const name = basename(reference.path);
    return inScopeFile("attachment", resolve(scope.directory, name), reference.displayName, await readScoped(scope, name));
  }
  const scope = await workspace();
  if (scope === null) return null;
  const locator = isAbsolute(reference.path)
    ? relative(scope.directory, resolve(reference.path))
    : reference.path.replace(/^\.[\\/]/, "");
  const parts = locator.split(/[\\/]/);
  if (locator.length === 0 || isAbsolute(locator) || parts.includes("..")) return null;
  const displayName = parts.join("/");
  if (!referenceableName(displayName)) return null;
  return inScopeFile("workspace", resolve(scope.directory, locator), displayName, await readScoped(scope, locator));
}

/** Reads each referenced file that is safe to compare; anything unreadable is simply not in scope. */
export async function loadInScopeFiles(
  references: readonly InScopeFileReference[],
  options: InScopeLoadOptions = {},
): Promise<InScopeFile[]> {
  let workspace: Promise<LocalFileScope | null> | undefined;
  const openWorkspace = () => workspace ??= options.sourceRoot === undefined
    ? Promise.resolve(null)
    : LocalFileScope.open(options.sourceRoot).catch(() => null);
  const files: InScopeFile[] = [];
  const seen = new Set<string>();
  for (const reference of references.slice(0, MAX_IN_SCOPE_FILES)) {
    let file: InScopeFile | null;
    try {
      file = await loadReference(reference, options, openWorkspace);
    } catch {
      continue;
    }
    if (file === null || seen.has(pathKey(file.path))) continue;
    seen.add(pathKey(file.path));
    files.push(file);
  }
  return files;
}

/** Reloads a previously compared file; a changed file no longer counts as the same source. */
export async function loadRecordedInScopeFile(
  record: InScopeFileRecord,
  options: InScopeLoadOptions = {},
): Promise<InScopeFile | null> {
  try {
    const file = await loadReference(
      { kind: record.kind, path: record.path, displayName: record.displayName },
      options,
      async () => options.sourceRoot === undefined ? null : LocalFileScope.open(options.sourceRoot),
    );
    return file !== null && file.hash === record.hash
      ? { ...file, displayName: record.displayName, ...(record.origin === undefined ? {} : { origin: record.origin }) }
      : null;
  } catch {
    return null;
  }
}

/**
 * A file attached in the review panel. Source and config files are attached unchanged, like
 * Copilot's "+"; diagnostic captures and other text are attached as their reduced copy.
 */
export type PanelFile =
  | { readonly mode: "attach"; readonly file: InScopeFile }
  | {
    readonly mode: "reduce";
    readonly path: string;
    readonly displayName: string;
    readonly content: string;
    readonly hash: string;
    readonly lines: number;
  };

/**
 * Reads one file from a confined directory: the session workspace (display name = its
 * workspace path) or the panel's upload folder (display name = the uploaded file name).
 */
export async function loadPanelFile(
  root: string,
  locator: string,
  kind: InScopeFileKind,
  displayName?: string,
): Promise<PanelFile> {
  const parts = locator.split(/[\\/]/).filter((part) => part.length > 0 && part !== ".");
  const path = parts.join("/");
  if (path.length === 0 || isAbsolute(locator) || parts.includes("..")) {
    throw new Error("Choose a file inside this session's workspace folder.");
  }
  const scope = await LocalFileScope.open(root);
  const content = await readScoped(scope, path);
  const name = displayName ?? path;
  const absolute = resolve(scope.directory, path);
  const file = referenceableName(name) ? inScopeFile(kind, absolute, name, content) : null;
  if (file !== null) return { mode: "attach", file };
  if (content.trim().length === 0) throw new Error(`${name} is empty.`);
  return { mode: "reduce", path: absolute, displayName: name, content, hash: hashText(content), lines: countLines(content) };
}

function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split(/\r\n|\n|\r/).length;
}

export function inScopeFileRecord(file: InScopeFile): InScopeFileRecord {
  const { content: _content, ...record } = file;
  return record;
}

function prefixTable(pattern: readonly string[]): number[] {
  const table = pattern.map(() => 0);
  let length = 0;
  for (let index = 1; index < pattern.length; index += 1) {
    while (length > 0 && pattern[index] !== pattern[length]) length = table[length - 1] ?? 0;
    if (pattern[index] === pattern[length]) length += 1;
    table[index] = length;
  }
  return table;
}

function occurrences(lines: readonly string[], pattern: readonly string[]): number[] {
  const table = prefixTable(pattern);
  const found: number[] = [];
  let matched = 0;
  for (let index = 0; index < lines.length; index += 1) {
    while (matched > 0 && lines[index] !== pattern[matched]) matched = table[matched - 1] ?? 0;
    if (lines[index] === pattern[matched]) matched += 1;
    if (matched === pattern.length) {
      found.push(index - pattern.length + 1);
      matched = 0;
    }
  }
  return found;
}

function isLabelFor(line: string, file: InScopeFile): boolean {
  const trimmed = line.trim();
  const label = (/^\[(.*)\]$/.exec(trimmed)?.[1] ?? trimmed)
    .trim()
    .replace(/^(?:\/\/+|#+|--|;+|>+|[*-]\s)\s*/, "")
    .replace(/^(?:file|source|path)\s*:\s*/i, "")
    .replace(/^[*_`"']+|[*_`"':]+$/g, "")
    .trim()
    .replaceAll("\\", "/")
    .toLowerCase();
  const display = file.displayName.replaceAll("\\", "/").toLowerCase();
  const base = display.split("/").at(-1) ?? display;
  return label.length > 0 && (label === display || label === base || label.endsWith(`/${base}`));
}

/**
 * Finds whole-file copies of in-scope files among complete pasted lines. Trailing whitespace
 * and line endings may differ; any other difference means the paste is not the same source.
 * A label line such as `total.ts` or `[File: total.ts]` and an enclosing code fence belong to
 * the copy.
 */
export function findInScopeCopies(content: string, files: readonly InScopeFile[]): InScopeCopy[] {
  const lines = [...sourceLines(content)];
  const texts = lines.map((line) => line.text.trimEnd());
  const candidates = files.flatMap((file) => {
    const significant = significantLines(file.content);
    return significant === null ? [] : [{ file, pattern: significant.lines }];
  }).sort((left, right) => right.pattern.length - left.pattern.length);
  const taken: Array<{ file: InScopeFile; first: number; last: number }> = [];
  const overlaps = (first: number, last: number) =>
    taken.some((range) => first <= range.last && range.first <= last);
  for (const { file, pattern } of candidates) {
    for (const start of occurrences(texts, pattern)) {
      const core = { first: start, last: start + pattern.length - 1 };
      if (overlaps(core.first, core.last)) continue;
      let { first, last } = core;
      const open = first > 0 ? FENCE_OPEN.exec(texts[first - 1] ?? "") : null;
      const close = last + 1 < texts.length ? FENCE_CLOSE.exec(texts[last + 1] ?? "") : null;
      if (open !== null && close !== null && open[1]?.[0] === close[1]?.[0]) {
        first -= 1;
        last += 1;
      }
      if (first > 0 && isLabelFor(texts[first - 1] ?? "", file)) first -= 1;
      if (overlaps(first, last)) ({ first, last } = core);
      taken.push({ file, first, last });
    }
  }
  return taken
    .sort((left, right) => left.first - right.first)
    .flatMap(({ file, first, last }) => {
      const start = lines[first]?.start;
      const end = lines[last]?.next;
      return start === undefined || end === undefined ? [] : [{ file, start, end }];
    });
}

export function removeInScopeCopies(content: string, copies: readonly InScopeCopy[]): string {
  let cursor = 0;
  let result = "";
  for (const copy of [...copies].sort((left, right) => left.start - right.start)) {
    if (copy.start < cursor) continue;
    result += content.slice(cursor, copy.start);
    cursor = copy.end;
  }
  return result + content.slice(cursor);
}

export function inScopeReferenceNote(file: InScopeFileRecord): string {
  const range = file.firstLine === file.lastLine ? `line ${file.firstLine}` : `lines ${file.firstLine}-${file.lastLine}`;
  return file.kind === "attachment"
    ? `[${file.displayName} ${range}: identical to the attached file ${file.path}; pasted copy omitted.]`
    : `[${file.displayName} ${range}: identical to the attached workspace file; pasted copy omitted.]`;
}
