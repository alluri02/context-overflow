import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { hashText, type EvidenceCoverageV2Report } from "@context-overflow/core";
import { ingest } from "@context-overflow/intake";
import { FileSystemStore } from "@context-overflow/retrieval";
import {
  createEvidenceCoverageRecord,
  runReviewPipeline,
  type EvidenceCoverageRecord,
} from "@context-overflow/review";

const fixtureRoot = fileURLToPath(new URL("../fixtures/pipeline-pivot/", import.meta.url));

export async function prepareGoldenPipeline(
  context: TestContext,
  scenario: "ci-noise-gap" | "unit-test-noise",
  options: { readonly omitSourceIds?: readonly string[] } = {},
): Promise<{
  readonly store: FileSystemStore;
  readonly assessment: Awaited<ReturnType<typeof runReviewPipeline>>["assessment"];
  readonly preparation: Awaited<ReturnType<typeof runReviewPipeline>>["preparation"];
  readonly record: EvidenceCoverageRecord;
}> {
  const sources = scenario === "ci-noise-gap"
    ? [{ id: "ci-log", path: "ci-noise-gap/ci.log" }]
    : [
      { id: "unit-tap", path: "unit-test-noise/test-output.tap" },
      { id: "unit-implementation", path: "unit-test-noise/total.ts" },
      { id: "unit-test", path: "unit-test-noise/total.test.ts" },
    ];
  const request = await readFile(join(fixtureRoot, scenario, "request.txt"), "utf8");
  const intake = await ingest({
    request,
    sources: sources.filter(({ id }) => !(options.omitSourceIds ?? []).includes(id)).map(({ id, path }) => ({
      kind: "file" as const,
      id,
      path: join(fixtureRoot, path),
    })),
  });
  const directory = await mkdtemp(join(process.cwd(), ".evidence-coverage-golden-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = await FileSystemStore.open(join(directory, "store"));
  const { assessment, preparation } = await runReviewPipeline({
    store,
    intake,
    options: {
      ...(scenario === "unit-test-noise"
        ? { reductionOptions: { neighborLines: 0 } }
        : {}),
      projectionFactory: ({ optimization }) => {
        const text = optimization.noise.preparedContext.context.preparedText;
        return {
          kind: "manual",
          policyVersion: "evidence-coverage-v2-golden-v1",
          text,
          textHash: hashText(text),
        };
      },
    },
  });
  const record = await createEvidenceCoverageRecord({
    store,
    assessment,
    preparation,
  });
  return { store, assessment, preparation, record };
}

export async function prepareGoldenCoverage(
  context: TestContext,
  scenario: "ci-noise-gap" | "unit-test-noise",
): Promise<EvidenceCoverageV2Report> {
  return (await prepareGoldenPipeline(context, scenario)).record.body.result;
}

export function parameterResults(report: EvidenceCoverageV2Report) {
  return Object.fromEntries(report.parameters.map(({ id, status, earnedPoints }) => [
    id,
    { status, earnedPoints },
  ]));
}
