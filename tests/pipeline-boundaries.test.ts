import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));

async function source(path: string): Promise<string> {
  return readFile(resolve(root, path), "utf8");
}

test("core and classifiers do not import application review or host code", async () => {
  const paths = [
    "packages/core/src",
    "packages/classifiers/src",
  ];
  for (const directory of paths) {
    const entries = await (await import("node:fs/promises")).readdir(resolve(root, directory), { withFileTypes: true });
    for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith(".ts"))) {
      const content = await source(`${directory}/${entry.name}`);
      assert.doesNotMatch(content, /from ["'](?:\.\.\/)+(?:review|apps)\b/);
      assert.doesNotMatch(content, /@context-overflow\/review/);
    }
  }
});

test("optimizer and reducer contract scaffolds do not import the concrete workflow classifier", async () => {
  const content = await source("packages/reducer/src/optimize.ts");
  assert.doesNotMatch(content, /@context-overflow\/classifiers/);
  assert.doesNotMatch(content, /classifiers\/src\/workflow/);
});

test("new browser-facing contract modules do not import Node hashing or runtime modules", async () => {
  for (const path of [
    "packages/core/src/workflow-contracts.ts",
    "packages/core/src/pipeline-contracts.ts",
  ]) {
    const content = await source(path);
    assert.doesNotMatch(content, /node:(?:crypto|fs|path|util)/);
  }
});
