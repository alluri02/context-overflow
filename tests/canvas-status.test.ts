import assert from "node:assert/strict";
import test from "node:test";
import { openCanvasReview, sufficiencyLabel } from "../apps/plugin/dist/extension-runtime.js";
import { pluginFixture } from "./plugin-helpers.ts";

const { sufficiencyStatus } = (await import(
  new URL("../apps/plugin/copilot-extension/context-overflow/canvas-status.mjs", import.meta.url).href
)) as {
  sufficiencyStatus(
    percent: unknown,
    detail: unknown,
    fallback: string,
    scoreKind?: "evidence-coverage-v2" | "legacy-sufficiency-v1",
  ): string;
};

test("canvas status uses the exact Evidence Coverage score label", () => {
  assert.equal(sufficiencyStatus(43, "insufficient", "Current receipt"), "Evidence Coverage score 43% · insufficient");
  assert.equal(sufficiencyStatus(92, "partial", "Current receipt"), "Evidence Coverage score 92% · partial");
  assert.equal(sufficiencyStatus(0, "insufficient", "Current receipt"), "Evidence Coverage score 0% · insufficient");
  assert.equal(sufficiencyStatus(100, "sufficient", "Current receipt"), "Evidence Coverage score 100% · sufficient");
  assert.equal(sufficiencyStatus(43, "", "Current receipt"), "Evidence Coverage score 43%");
  assert.equal(
    sufficiencyStatus(43, "partial", "Current receipt", "legacy-sufficiency-v1"),
    "Sufficiency 43% · partial",
  );
});

test("canvas status falls back rather than inventing a score it does not have", () => {
  // An unscored panel must not display a placeholder percentage: the number is only
  // meaningful because it is derived from the receipt.
  for (const absent of [undefined, null, "43", Number.NaN, -1, 101]) {
    assert.equal(sufficiencyStatus(absent, "insufficient", "Current receipt"), "Current receipt");
  }
  assert.equal(sufficiencyStatus(43.5, "partial", "Current receipt"), "Evidence Coverage score 43.5% · partial");
});

test("the canvas provider's formatter agrees with the built runtime's on every input", () => {
  // The formatter exists twice on purpose: the canvas provider is loaded before the built
  // runtime is resolvable, so it cannot import it. If the two ever drift, the score in the
  // panel chrome and the score in the clickable chat link would disagree, which is exactly
  // the kind of unsourced number this project exists to refuse.
  const cases: [unknown, unknown][] = [
    [43, "insufficient"], [92, "partial"], [0, "insufficient"], [100, "sufficient"], [43, ""],
    [undefined, "insufficient"], [null, "insufficient"], ["43", "insufficient"], [Number.NaN, "insufficient"],
    [43.5, "insufficient"], [-1, "insufficient"], [101, "insufficient"], [43, undefined], [43, null], [43, 7],
  ];
  for (const [percent, detail] of cases) {
    assert.equal(
      sufficiencyStatus(percent, detail, "Open local review"),
      sufficiencyLabel(percent, detail, "Open local review"),
      `formatters disagree for percent=${String(percent)} detail=${String(detail)}`,
    );
  }
});

test("the review canvas reports the receipt's own sufficiency score to the host chrome", async (context) => {  const fixture = await pluginFixture(context);
  const receipt = await fixture.prepare();
  assert.equal(receipt.schemaVersion, 2);
  if (receipt.schemaVersion !== 2) throw new Error("Expected a pipeline receipt.");
  const previous = process.env.CONTEXT_OVERFLOW_CONFIG;
  process.env.CONTEXT_OVERFLOW_CONFIG = fixture.configPath;
  context.after(() => {
    if (previous === undefined) delete process.env.CONTEXT_OVERFLOW_CONFIG;
    else process.env.CONTEXT_OVERFLOW_CONFIG = previous;
  });
  const opened = await openCanvasReview(receipt.binding.anchorCaseHandle);
  context.after(() => opened.close());
  assert.deepEqual(opened.sufficiency, {
    percent: receipt.evidenceCoverage.coverage,
    verdict: receipt.evidenceCoverage.verdict,
    decision: receipt.gate.decision,
    scoreKind: "evidence-coverage-v2",
  });
  // The score the chrome shows must be the score the opened panel explains, so a judge
  // reading the chip and a reviewer reading the panel never see different numbers.
  assert.equal(
    sufficiencyStatus(opened.sufficiency.percent, opened.sufficiency.verdict, "Current receipt"),
    `Evidence Coverage score ${receipt.evidenceCoverage.coverage}% · ${receipt.evidenceCoverage.verdict}`,
  );
  assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\//);
});
