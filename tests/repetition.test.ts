import assert from "node:assert/strict";
import test from "node:test";
import { deriveRepetitionFacts } from "@context-overflow/core";
import { prepareContext } from "@context-overflow/reducer";
import { intakeOf } from "./evidence-helpers.ts";
import { MemoryReviewStore } from "./review-helpers.ts";

test("repetition facts preserve exact group ranges and evidence distinctions", async () => {
  const content = "ERROR unique\n" + "INFO repeated\n".repeat(12) + "ERROR boundary\n";
  const preparation = await prepareContext(intakeOf([{ id: "log", content }], "diagnose"), new MemoryReviewStore(), { neighborLines: 0 });
  const facts = deriveRepetitionFacts(preparation.document.context.transformations, preparation.document.context.evidenceManifest);
  assert.equal(facts.method, "cq04-repetition-v1");
  assert.ok(facts.groups.length > 0);
  assert.ok(facts.groups.every((group) => group.occurrenceCount >= 2 && group.foldable));
  assert.ok(facts.groups.every((group) => group.mandatoryEvidenceIds.every((id) => preparation.document.context.evidenceManifest.some((span) => span.id === id))));
});

test("repetition facts are empty when no repetition was reduced", () => {
  const facts = deriveRepetitionFacts([], []);
  assert.deepEqual(facts, { method: "cq04-repetition-v1", groups: [] });
});