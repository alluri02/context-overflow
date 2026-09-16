import { parseArgs } from "node:util";
import { DEFAULT_REDUCTION_OPTIONS, ReductionOptionsSchema, deriveDeveloperSignals, deriveMissingFacts, deriveModelFitFacts, deriveReductionFacts, deriveRepetitionCandidates, deriveRepetitionFacts, deriveSourceMatches, evaluateEvidenceGate, withExactContentMatches } from "@context-overflow/core";
import { prepareContext, retrieveContent } from "@context-overflow/reducer";
import { assessCompleteness, extractEvidence, parseDiagnosticFacts } from "@context-overflow/evidence";
import type { RetrievalTarget } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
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
  const result = await prepareContext(intake, store, options);
  const gate = evaluateEvidenceGate({
      integrity: result.integrity,
      readiness: result.document.context.readiness,
      sourceTypes: result.root.intake.sources.map(({ artifact }) => artifact.type),
      sources: result.root.intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name, content: artifact.content })),
      evidence: result.document.context.evidenceManifest,
      estimatedContextTokens: result.document.tokenChange.after.count,
      intent: result.root.intake.intent.intent,
      intentStatus: result.root.intake.intent.status,
  });
  const diagnostics = parseDiagnosticFacts(extractEvidence(result.root.intake));
  const completeness = assessCompleteness(extractEvidence(result.root.intake));
  const repetition = deriveRepetitionFacts(result.document.context.transformations, result.document.context.evidenceManifest);
  const missingFacts = deriveMissingFacts(gate.sufficiency);
  const sourceMatches = withExactContentMatches(
    deriveSourceMatches(result.document.context.evidenceManifest, result.root.intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name }))),
    result.root.intake.sources.filter(({ artifact }) => ["stdin", "pasted-text", "local-review-upload"].includes(String(artifact.metadata.origin))).map(({ artifact }) => artifact.content),
    result.root.intake.sources.filter(({ artifact }) => artifact.metadata.origin === "local-file").map(({ artifact }) => ({ id: artifact.id, content: artifact.content })),
  );
  const repetitionCandidates = deriveRepetitionCandidates(result.root.intake.sources.map(({ artifact }) => ({ id: artifact.id, content: artifact.content })), result.document.context.evidenceManifest);
  const reduction = deriveReductionFacts(
    result.root.intake.sources.reduce((bytes, { artifact }) => bytes + artifact.byteLength, 0),
    result.document.context.preparedText,
    result.document.tokenChange,
    result.document.context.transformations,
    null,
    { scopeKind: (result.root.schemaVersion === 3 || result.root.schemaVersion === 4) && result.root.scope !== undefined ? result.root.scope.kind : "whole-intake", mandatoryEvidencePreserved: true },
  );
  const modelFit = deriveModelFitFacts(result.root.intake.request ?? "");
  const signals = deriveDeveloperSignals({
    sufficiency: gate.sufficiency, evidence: result.document.context.evidenceManifest,
    warnings: result.document.context.warnings, transformations: result.document.context.transformations,
    readiness: result.document.context.readiness, sourceCount: result.root.intake.sources.length,
    sourceMatches, repetitionFacts: repetition, missingFactsReport: missingFacts,
  });
  if (values.json === true) {
    process.stdout.write(`${JSON.stringify({ kind: "local-preparation-diagnostic", sufficiency: gate.sufficiency, signals, diagnostics, completeness, repetition, repetitionCandidates, missingFacts, sourceMatches, reduction, modelFit, ...result }, null, 2)}\n`);
  } else {
    process.stdout.write(`Evidence sufficiency: ${gate.sufficiency.percent}% (${gate.sufficiency.verdict}); signals ${signals.signals.map((item) => `${item.id}=${item.status}`).join(", ")}.\n`);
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
