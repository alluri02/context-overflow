import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  findInScopeCopies,
  findInScopeFileReferences,
  inScopeReferenceNote,
  loadInScopeFiles,
  removeInScopeCopies,
} from "../apps/plugin/dist/in-scope-files.js";
import type { InScopeFile } from "../apps/plugin/dist/in-scope-files.js";
import { temporaryDirectory } from "./cli-helpers.ts";

const source = [
  "export function total(prices: number[]): number {",
  "  return prices.reduce((sum, price) => sum + price, 0);",
  "}",
  "",
].join("\n");
const testSource = [
  "import { strict as assert } from \"node:assert\";",
  "import { total } from \"./total\";",
  "",
  "assert.equal(total([1, 2, 3]), 6);",
  "",
].join("\n");
const uuid = "3f2b8c1a-9d4e-4f6a-8b7c-1e2d3c4b5a69";

function file(displayName: string, content: string, lastLine: number): InScopeFile {
  return {
    kind: "attachment",
    path: `/attachments/${uuid}-${displayName}`,
    displayName,
    hash: `sha256:${"0".repeat(64)}`,
    firstLine: 1,
    lastLine,
    content,
  };
}

test("in-scope references come from + attachments, workspace mentions and tagged files", async (context) => {
  const home = join(await temporaryDirectory(context), "copilot home");
  const attached = join(home, "attachments", `${uuid}-total.ts`);
  const parenthesized = join(home, "workspaces", "session-a", "attachments", `${uuid}-report (1).ts`);
  const pastedText = join(home, "attachments", "pasted-text-64f568b3-c362-4b3c-983a-73f03b4b7964.txt");
  const workspaceFile = join(home, "..", "workspace", "src", "app.ts");
  const prompt = [
    `Fix this Attached file: total.ts (${attached}) and Attached file: report (1).ts (${parenthesized})why?`,
    "<copilot-ref kind=\"file\" target-id=\"src/total.test.ts\" label=\"src/total.test.ts\" />",
    "<copilot-ref kind=\"directory\" target-id=\"src\" label=\"src\" />",
    `Attached file: 40 lines (${pastedText})`,
    "<tagged_files>",
    `* ${attached} (3 lines)`,
    `* ${workspaceFile} (12 lines)`,
    `* ${pastedText} (40 lines)`,
    "</tagged_files>",
  ].join("\n");

  assert.deepEqual(findInScopeFileReferences(prompt), [
    { kind: "attachment", path: attached, displayName: "total.ts" },
    { kind: "attachment", path: parenthesized, displayName: "report (1).ts" },
    { kind: "workspace", path: "src/total.test.ts", displayName: "src/total.test.ts" },
    { kind: "workspace", path: workspaceFile, displayName: "app.ts" },
  ]);
  assert.deepEqual(findInScopeFileReferences("Attached file: notes (staging) and no path"), []);
});

test("in-scope files are read only from Copilot attachment folders and the session workspace", async (context) => {
  const directory = await temporaryDirectory(context);
  const home = join(directory, "copilot home");
  const shared = join(home, "attachments");
  const sessionAttachments = join(home, "workspaces", "session-a", "attachments");
  const outside = join(directory, "elsewhere", "attachments");
  const workspace = join(directory, "workspace");
  for (const target of [shared, sessionAttachments, outside, join(workspace, "src")]) await mkdir(target, { recursive: true });
  await writeFile(join(shared, `${uuid}-total.ts`), source, "utf8");
  await writeFile(join(sessionAttachments, `${uuid}-helper.ts`), testSource, "utf8");
  await writeFile(join(outside, `${uuid}-escape.ts`), source, "utf8");
  await writeFile(join(shared, `${uuid}-ci.log`), "INFO step one\nERROR step two failed\n", "utf8");
  await writeFile(join(workspace, "src", "total.test.ts"), testSource, "utf8");
  await writeFile(join(workspace, "notes.ts"), "ok 1 - total fixture setup 1\nnot ok 2 - total adds prices\n", "utf8");
  await writeFile(join(workspace, "tiny.ts"), "export const x = 1;\n", "utf8");
  await writeFile(join(directory, "outside.ts"), source, "utf8");

  const files = await loadInScopeFiles([
    { kind: "attachment", path: join(shared, `${uuid}-total.ts`), displayName: "total.ts" },
    { kind: "attachment", path: join(sessionAttachments, `${uuid}-helper.ts`), displayName: "helper.ts" },
    { kind: "attachment", path: join(outside, `${uuid}-escape.ts`), displayName: "escape.ts" },
    { kind: "attachment", path: join(shared, `${uuid}-ci.log`), displayName: "ci.log" },
    { kind: "attachment", path: join(shared, `${uuid}-missing.ts`), displayName: "missing.ts" },
    { kind: "workspace", path: "src/total.test.ts", displayName: "src/total.test.ts" },
    { kind: "workspace", path: "notes.ts", displayName: "notes.ts" },
    { kind: "workspace", path: "tiny.ts", displayName: "tiny.ts" },
    { kind: "workspace", path: "../outside.ts", displayName: "../outside.ts" },
    { kind: "workspace", path: join(directory, "outside.ts"), displayName: "outside.ts" },
  ], { copilotHome: home, sourceRoot: workspace });

  assert.deepEqual(files.map(({ kind, displayName, firstLine, lastLine }) => ({ kind, displayName, firstLine, lastLine })), [
    { kind: "attachment", displayName: "total.ts", firstLine: 1, lastLine: 3 },
    { kind: "attachment", displayName: "helper.ts", firstLine: 1, lastLine: 4 },
    { kind: "workspace", displayName: "src/total.test.ts", firstLine: 1, lastLine: 4 },
  ]);
  assert.ok(files.every(({ hash }) => /^sha256:[0-9a-f]{64}$/.test(hash)));
  assert.deepEqual(await loadInScopeFiles([
    { kind: "workspace", path: "src/total.test.ts", displayName: "src/total.test.ts" },
  ], { copilotHome: home }), []);
});

test("whole pasted copies are found with their label or fence, and partial copies are not", () => {
  const files = [file("total.ts", source, 3), file("total.test.ts", testSource, 4)];
  const crlfCopy = `${source.replaceAll("\n", "  \r\n")}`;
  const before = "Fix the failing tests\nnot ok 1 - total adds positive prices\n\n";
  const partial = "export function total(prices: number[]): number {\n  return 0;\n}\n";
  const content = `${before}[File: total.ts]\n${crlfCopy}\n\`\`\`ts\n${testSource}\`\`\`\n${partial}`;

  const copies = findInScopeCopies(content, files);
  assert.deepEqual(copies.map(({ file: match }) => match.displayName), ["total.ts", "total.test.ts"]);
  assert.equal(removeInScopeCopies(content, copies), `${before}\n${partial}`);
  assert.deepEqual(findInScopeCopies(`${before}${partial}`, files), []);
  assert.deepEqual(findInScopeCopies(`intro\n${source}`.replace("sum + price", "sum - price"), files), []);
});

test("reference notes name the file, its line range and where to read it", () => {
  assert.equal(
    inScopeReferenceNote({ kind: "attachment", path: "C:\\a\\x-total.ts", displayName: "total.ts", hash: "h", firstLine: 1, lastLine: 3 }),
    "[total.ts lines 1-3: identical to the attached file C:\\a\\x-total.ts; pasted copy omitted.]",
  );
  assert.equal(
    inScopeReferenceNote({ kind: "workspace", path: "C:\\w\\src\\total.test.ts", displayName: "src/total.test.ts", hash: "h", firstLine: 2, lastLine: 9 }),
    "[src/total.test.ts lines 2-9: identical to the attached workspace file; pasted copy omitted.]",
  );
});
