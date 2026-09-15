import assert from "node:assert/strict";
import test from "node:test";
import { PreparationRootSchema, createSourceIndex, hashText, utf8EstimateTokenizer } from "@context-overflow/core";
import { prepareScopedContext } from "@context-overflow/reducer";
import { MemoryReviewStore } from "./review-helpers.ts";
import { intakeOf } from "./evidence-helpers.ts";

test("scoped preparation keeps mandatory evidence inline outside the selected range", async () => {
  const content = "INFO setup\nERROR selected failure\nINFO trailing context\n";
  const intake = intakeOf([{ id: "log", content }], "diagnose");
  const index = createSourceIndex(content);
  const selected = index.rangeFor(0, content.indexOf("ERROR"));
  const root = PreparationRootSchema.parse({
    schemaVersion: 3, method: "reversible-scoped-v1", intake,
    options: { neighborLines: 0 }, tokenizer: utf8EstimateTokenizer.descriptor,
    scope: { kind: "explicit-source-range", ranges: [{
      artifactId: "log", range: selected, expectedHash: hashText(content.slice(0, selected.utf16.end)), role: "selected",
    }] },
  }) as Extract<import("@context-overflow/core").PreparationRoot, { schemaVersion: 3 }>;
  const prepared = await prepareScopedContext(root, new MemoryReviewStore());
  assert.match(prepared.document.context.preparedText, /ERROR selected failure/);
  const evidence = prepared.document.context.evidenceManifest.find((span) => span.category === "error-message");
  assert.ok(evidence);
  assert.ok(prepared.document.mappings.some((mapping) => mapping.kind === "retained"
    && mapping.source.artifactId === "log"
    && mapping.source.range.utf16.start <= evidence.range.utf16.start
    && mapping.source.range.utf16.end >= evidence.range.utf16.end));
});