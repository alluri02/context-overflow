import { parseArgs } from "node:util";
import { DEFAULT_REDUCTION_OPTIONS, ReductionOptionsSchema, deriveModelFitFacts, hashText } from "@context-overflow/core";
import { retrieveContent } from "@context-overflow/reducer";
import type { RetrievalTarget } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import {
  createEvidenceCoverageRecord,
  createPipelinePreparationSummary,
  pipelineReductionFacts,
  putPipelineAssessment,
  runReviewPipeline,
} from "@context-overflow/review";
import type { ContextPipelineProjectionContext } from "@context-overflow/review";
import { ingest, parseIngestArguments } from "./ingest.js";
import { InputError } from "./input.js";

export async function prepare(args: string[]): Promise<void> {
  // Preparation-only options precede intake arguments, so values of --text,
  // --request and source locators pass untouched to the existing intake parser.
  let boundary = 0;
  while (boundary < args.length) {
    const argument = args[boundary];
    if (argument === "--json") {
      boundary += 1;
    } else if (argument === "--store" || argument === "--neighbors") {
      boundary += 2;
    } else if (argument?.startsWith("--store=") || argument?.startsWith("--neighbors=")) {
      boundary += 1;
    } else {
      break;
    }
  }
  const { values, tokens } = parseArgs({
    args: args.slice(0, boundary),
    options: { store: { type: "string" }, neighbors: { type: "string" }, json: { type: "boolean" } },
    strict: true,
    tokens: true,
  });
  for (const name of ["store", "neighbors", "json"]) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new InputError("invalid-input", `Provide --${name} only once.`);
    }
  }
  if (values.neighbors !== undefined && !/^(?:0|[1-9]\d*)$/.test(values.neighbors)) {
    throw new InputError("invalid-input", "--neighbors must be an integer from 0 through 100, without signs, fractions or whitespace.");
  }
  const options = ReductionOptionsSchema.parse({
    neighborLines: values.neighbors === undefined ? DEFAULT_REDUCTION_OPTIONS.neighborLines : Number(values.neighbors),
  });
  const intake = await ingest(parseIngestArguments(args.slice(boundary)));
  const store = await FileSystemStore.open(values.store ?? ".context-overflow");
  const { assessment, preparation } = await runReviewPipeline({
    store,
    intake,
    options: {
      reductionOptions: options,
      projectionFactory: (context: ContextPipelineProjectionContext) => {
        const text = context.optimization.noise.preparedContext.context.preparedText;
        return { kind: "manual", policyVersion: "cli-preparation-v1", textHash: hashText(text), text };
      },
    },
  });
  const assessmentHandle = await putPipelineAssessment(store, assessment);
  const evidenceCoverage = await createEvidenceCoverageRecord({
    store,
    assessment,
    preparation,
  });
  const result = preparation;
  const summary = createPipelinePreparationSummary(
    assessment,
    preparation,
    evidenceCoverage,
    assessmentHandle,
  );
  const reduction = pipelineReductionFacts(
    assessment,
    result.root.intake.sources.reduce((bytes, { artifact }) => bytes + artifact.byteLength, 0),
  );
  const modelFit = deriveModelFitFacts(result.root.intake.request ?? "");
  if (values.json === true) {
    process.stdout.write(`${JSON.stringify({
      kind: "local-preparation-diagnostic",
      schemaVersion: 2,
      evidenceCoverage: summary.evidenceCoverage,
      gate: summary.gate,
      signals: summary.signals,
      diagnostics: summary.diagnostics,
      completeness: summary.completeness,
      repetition: summary.repetition,
      repetitionCandidates: summary.pipeline.cq.repetitionCandidates,
      missingFacts: summary.pipeline.cq.missingFacts,
      sourceMatches: summary.pipeline.cq.sourceMatches,
      reduction,
      modelFit,
      pipeline: summary.pipeline,
      ...result,
    }, null, 2)}\n`);
  } else {
    const coverage = summary.evidenceCoverage;
    process.stdout.write(
      `Evidence Coverage v2: ${coverage.coverage === null ? "not scored" : `${coverage.coverage}%`} (${coverage.verdict}); validated preparation; signals ${summary.signals.signals.map((item) => `${item.id}=${item.status}`).join(", ")}.\n`,
    );
    process.stdout.write(result.document.context.preparedText);
  }
}

export async function retrieve(args: string[]): Promise<void> {
  const { values, tokens } = parseArgs({
    args,
    options: {
      store: { type: "string" },
      case: { type: "string" },
      handle: { type: "string" },
      evidence: { type: "string" },
    },
    strict: true,
    tokens: true,
  });
  for (const name of ["store", "case", "handle", "evidence"]) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new InputError("invalid-input", `Provide --${name} only once.`);
    }
  }
  if (values.case === undefined || (values.handle === undefined) === (values.evidence === undefined)) {
    throw new InputError("invalid-input", "retrieve requires an independently expected --case handle and exactly one of --handle or --evidence.");
  }
  let target: RetrievalTarget;
  if (values.handle !== undefined) {
    target = { handle: values.handle };
  } else if (values.evidence !== undefined) {
    target = { evidenceId: values.evidence };
  } else {
    throw new InputError("invalid-input", "Provide an explicit retrieval handle or occurrence ID.");
  }
  const store = await FileSystemStore.open(values.store ?? ".context-overflow", { create: false });
  const bytes = await retrieveContent(store, values.case, target);
  process.stdout.write(bytes);
}
