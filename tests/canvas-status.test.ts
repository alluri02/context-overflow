import assert from "node:assert/strict";
import test from "node:test";
import { openCanvasReview } from "../apps/plugin/dist/extension-runtime.js";
import { pluginFixture } from "./plugin-helpers.ts";

const { sufficiencyStatus } = (await import(
  new URL("../apps/plugin/copilot-extension/context-overflow/canvas-status.mjs", import.meta.url).href
)) as { sufficiencyStatus(percent: unknown, detail: unknown, fallback: string): string };

test("canvas status leads with the sufficiency score the panel then explains", () => {
  assert.equal(sufficiencyStatus(43, "insufficient", "Current receipt"), "Sufficiency 43% · insufficient");
  assert.equal(sufficiencyStatus(92, "partial", "Current receipt"), "Sufficiency 92% · partial");
  assert.equal(sufficiencyStatus(0, "insufficient", "Current receipt"), "Sufficiency 0% · insufficient");
  assert.equal(sufficiencyStatus(100, "sufficient", "Current receipt"), "Sufficiency 100% · sufficient");
  assert.equal(sufficiencyStatus(43, "", "Current receipt"), "Sufficiency 43%");
});

test("canvas status falls back rather than inventing a score it does not have", () => {
  // An unscored panel must not display a placeholder percentage: the number is only
  // meaningful because it is derived from the receipt.
  for (const absent of [undefined, null, "43", Number.NaN, 43.5, -1, 101]) {
    assert.equal(sufficiencyStatus(absent, "insufficient", "Current receipt"), "Current receipt");
  }
});

test("the review canvas reports the receipt's own sufficiency score to the host chrome", async (context) => {
  const fixture = await pluginFixture(context);
  const receipt = await fixture.prepare();
  const previous = process.env.CONTEXT_OVERFLOW_CONFIG;
  process.env.CONTEXT_OVERFLOW_CONFIG = fixture.configPath;
  context.after(() => {
    if (previous === undefined) delete process.env.CONTEXT_OVERFLOW_CONFIG;
    else process.env.CONTEXT_OVERFLOW_CONFIG = previous;
  });
  const opened = await openCanvasReview(receipt.binding.anchorCaseHandle);
  context.after(() => opened.close());
  assert.deepEqual(opened.sufficiency, {
    percent: receipt.gate.sufficiency.percent,
    verdict: receipt.gate.sufficiency.verdict,
    decision: receipt.gate.decision,
  });
  // The score the chrome shows must be the score the opened panel explains, so a judge
  // reading the chip and a reviewer reading the panel never see different numbers.
  assert.equal(
    sufficiencyStatus(opened.sufficiency.percent, opened.sufficiency.verdict, "Current receipt"),
    `Sufficiency ${receipt.gate.sufficiency.percent}% · ${receipt.gate.sufficiency.verdict}`,
  );
  assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\//);
});
