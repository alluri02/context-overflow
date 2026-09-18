import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  createSourceIndex,
  deriveSourceMatches,
  evidenceIdFor,
  hashText,
  withExactContentMatches,
} from "@context-overflow/core";
import { loadPreparedContext } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import {
  createAutomaticPasteWorkflow,
} from "../apps/plugin/dist/paste-workflow.js";
import {
  expandCopilotPastedTextPrompt,
  hasCopilotPastedTextReference,
} from "../apps/plugin/dist/paste-attachment.js";
import { temporaryDirectory } from "./cli-helpers.ts";

function testOutput(): string {
  return [
    "not ok 121 - total adds positive prices",
    "AssertionError: expected total to include every price",
    "Expected: 6",
    "Received: 5",
    "    at total (total.ts:2:3)",
    "    at TestContext.<anonymous> (total.test.ts:8:5)",
    "not ok 122 - total handles a single price",
    "AssertionError: expected a single price to be unchanged",
    "Expected: 4",
    "Received: 3",
    "    at total (total.ts:2:3)",
    "    at TestContext.<anonymous> (total.test.ts:14:5)",
    ...Array.from({ length: 40 }, (_, index) => `ok ${index + 1} - total fixture setup`),
  ].join("\n");
}

async function sourcesIn(root: string, caseHandle: string) {
  const store = await FileSystemStore.open(join(root, "store"), { create: false });
  const preparation = await loadPreparedContext(store, caseHandle);
  return preparation.root.intake.sources.map(({ artifact }) => artifact);
}

test("automatic capture keeps supplied total.ts and total.test.ts as named sources", async (context) => {
  const directory = await temporaryDirectory(context);
  const root = join(directory, "automatic-paste");
  const output = testOutput();
  const workflow = createAutomaticPasteWorkflow(root);
  const result = await workflow.handlePrompt(
    `Fix the failing total unit tests\n\n${output}`,
    {
      request: "Fix the failing total unit tests using the supplied implementation and test file.",
      sources: [
        { id: "unit-tap", name: "test-output.tap", content: output },
        { id: "unit-implementation", name: "total.ts", content: "export function total(prices: number[]): number {\n  return prices.reduce((sum, price) => sum + price, 0);\n}\n" },
        { id: "unit-test", name: "total.test.ts", content: "import { total } from './total';\n\nif (total([1, 2, 3]) !== 6) throw new Error('bad total');\n" },
      ],
    },
  );
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected a review.");
  assert.equal(result.summary.namedButAbsent.length, 0);
  const state = await workflow.current();
  assert.ok(state);
  assert.equal(state.sourceCount, 3);
  const sources = await sourcesIn(root, state.binding.caseHandle);
  assert.deepEqual(sources.map(({ id, name }) => ({ id, name })), [
    { id: "unit-tap", name: "test-output.tap" },
    { id: "unit-implementation", name: "total.ts" },
    { id: "unit-test", name: "total.test.ts" },
  ]);
  assert.equal(sources[1]?.content.includes("return prices"), true);
});

test("unrelated and unnamed evidence do not clear a named-file gap", async (context) => {
  const directory = await temporaryDirectory(context);
  const root = join(directory, "automatic-paste");
  const workflow = createAutomaticPasteWorkflow(root);
  const result = await workflow.handlePrompt(
    `Fix the failing total unit tests\n\n${testOutput()}`,
    {
      request: "Fix the failing total unit tests.",
      sources: [{ id: "unit-tap", name: "test-output.tap", content: testOutput() }],
    },
  );
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected a review.");
  assert.equal(result.summary.namedButAbsent.length, 0);
  assert.equal(result.summary.verdict, "insufficient");

  const after = await workflow.addEvidence("export const unrelated = true;\n");
  assert.equal(after.summary.namedButAbsent.length, 0);
  assert.equal(after.summary.verdict, "insufficient");
  const state = await workflow.current();
  assert.ok(state);
  const sources = await sourcesIn(root, state.binding.caseHandle);
  assert.equal(sources.at(-1)?.name, "pasted-text");
});

test("duplicate basenames stay ambiguous while authorized full names can disambiguate", () => {
  const content = "src/one/total.ts";
  const index = createSourceIndex(content);
  const span = {
    id: evidenceIdFor("log", index.rangeFor(0, content.length), "path"),
    artifactId: "log",
    range: index.rangeFor(0, content.length),
    content,
    category: "path" as const,
    confidence: 0.9,
    protectionReason: "fixture",
    hash: hashText(content),
  };
  const ambiguous = deriveSourceMatches([span], [
    { id: "one", name: "total.ts" },
    { id: "two", name: "total.ts" },
  ]);
  assert.equal(ambiguous.status, "ambiguous");
  assert.deepEqual(ambiguous.matches[0]?.sourceIds, ["one", "two"]);
  const withAuthorizedMetadata = deriveSourceMatches([span], [
    { id: "one", name: "src/one/total.ts" },
    { id: "two", name: "src/two/total.ts" },
  ]);
  assert.equal(withAuthorizedMetadata.status, "unique");
  assert.deepEqual(withAuthorizedMetadata.matches[0]?.sourceIds, ["one"]);
  const exact = withExactContentMatches(
    ambiguous,
    ["export const total = 1;\n"],
    [{ id: "one", content: "export const total = 1;\n" }, { id: "two", content: "export const total = 2;\n" }],
  );
  assert.equal(exact.status, "ambiguous");
  assert.deepEqual(exact.exactContentMatches.map(({ sourceId }) => sourceId), ["one"]);
});

test("File-looking text in an unnamed paste is not trusted as its source filename", async (context) => {
  const directory = await temporaryDirectory(context);
  const workflow = createAutomaticPasteWorkflow(join(directory, "automatic-paste"));
  const content = [
    "File: total.ts",
    "ERROR: total failed",
    ...Array.from({ length: 40 }, (_, index) => `INFO: retained line ${index + 1}`),
  ].join("\n");
  const result = await workflow.handlePrompt(`Diagnose this failure\n\n${content}`);
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("Expected a review.");
  assert.equal(result.summary.namedButAbsent.length, 0);
  assert.equal(result.summary.decision, "gather-more-evidence");
  const state = await workflow.current();
  assert.ok(state);
  const sources = await sourcesIn(join(directory, "automatic-paste"), state.binding.caseHandle);
  assert.equal(sources[0]?.name, "pasted-text");
  assert.notEqual(sources[0]?.name, "total.ts");
});

test("unauthorized pasted-text attachment paths remain refused", async (context) => {
  const directory = await temporaryDirectory(context);
  const copilotHome = join(directory, "copilot-home");
  const outside = join(directory, "outside");
  const attachmentPath = join(outside, "pasted-text-11111111-2222-3333-4444-555555555555.txt");
  await mkdir(outside, { recursive: true });
  await writeFile(attachmentPath, "ERROR unauthorized\n", "utf8");
  const prompt = `Attached file: 1 line (${attachmentPath})`;
  assert.equal(hasCopilotPastedTextReference(prompt), true);
  await assert.rejects(
    () => expandCopilotPastedTextPrompt(prompt, "safe-session", { copilotHome }),
    /not in a Copilot attachment directory/,
  );
  assert.equal(await readFile(attachmentPath, "utf8"), "ERROR unauthorized\n");
});
