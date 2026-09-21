import {
  deriveMissingFacts,
  deriveRepetitionCandidates,
  deriveSourceMatches,
  hashText,
  IntakeOutputSchema,
  PipelineClassificationEnvelopeSchema,
  OriginalAnalysisSchema,
  SourceError,
  TextSchema,
  createSourceIndex,
  type IntakeOutput,
  type OriginalAnalysis,
  type PipelineClassificationEnvelope,
  type SufficiencyReport,
  type ContradictionDeclaration,
  AuthorizedSourceComparisonSchema,
  type AuthorizedSourceComparison,
} from "@context-overflow/core";
import { extractEvidence } from "./index.js";
import { assessCompleteness } from "./completeness.js";
import { parseDiagnosticFacts } from "./diagnostics.js";
import { withExactContentMatches } from "@context-overflow/core";
import { sourceLines } from "@context-overflow/core";

export type PipelineAnalysis = OriginalAnalysis;

export interface OriginalAnalysisInput {
  readonly intake: IntakeOutput;
  readonly classification: PipelineClassificationEnvelope;
  readonly exactSourceBlocks?: readonly string[];
  readonly sufficiency?: SufficiencyReport;
  readonly authorizedSourceComparisons?: readonly AuthorizedSourceComparison[];
}

function countUnit(source: string): "failures" | "test-files" | "unknown" {
  if (/Test Files\s+\d+\s+failed/i.test(source)) return "test-files";
  if (/(?:Tests\s+\d+\s+failed|(?:failures?|failed)\s*[:=]\s*\d+)/i.test(source)) return "failures";
  return "unknown";
}

function parseContradictionDeclarations(artifact: IntakeOutput["sources"][number]["artifact"]): ContradictionDeclaration[] {
  const index = createSourceIndex(artifact.content);
  const declarations: ContradictionDeclaration[] = [];
  let runId: string | null = null;
  let scopeCitation: { artifactId: string; range: ReturnType<typeof index.rangeFor> } | undefined;
  for (const line of sourceLines(artifact.content)) {
    const run = /\b(?:run[_ -]?id|run)\s*[:=]\s*([A-Za-z0-9][A-Za-z0-9._:-]*)|\bCI\s+run\s+([A-Za-z0-9][A-Za-z0-9._:-]*)/i.exec(line.text);
    const capturedRunId = run?.[1] ?? run?.[2];
    if (capturedRunId !== undefined) {
      runId = capturedRunId;
      scopeCitation = { artifactId: artifact.id, range: index.rangeFor(line.start, line.next) };
    }
    const overall = /^[ \t]*(?:(?:INFO|\[INFO\])[: \t]+)?overall result:[ \t]*(passed|failed|success|failure)[ \t]*$/i.exec(line.text);
    const exit = /^[ \t]*(?:(?:INFO|\[INFO\])[: \t]+)?exit (?:code|status):[ \t]*(-?\d{1,10})[ \t]*$/i.exec(line.text);
    const kind = overall !== null ? "overall-result" : exit !== null ? "exit-status" : undefined;
    const captured = overall?.[1] ?? exit?.[1];
    if (kind === undefined || captured === undefined) continue;
    const outcome = overall !== null
      ? /^(?:passed|success)$/i.test(captured) ? "success" : "failure"
      : Number(captured) === 0 ? "success" : "failure";
    declarations.push({
      declarationId: `declaration-${artifact.id}-${line.start}-${kind}`,
      sourceId: artifact.id,
      kind,
      value: overall !== null ? captured.toLowerCase() : String(Number(captured)),
      outcome,
      citation: { artifactId: artifact.id, range: index.rangeFor(line.start, line.next) },
      runId,
      scopeCitations: scopeCitation === undefined ? [] : [scopeCitation],
    });
  }
  return declarations;
}

export function analyzeOriginalSources(input: OriginalAnalysisInput): PipelineAnalysis {
  const intake = IntakeOutputSchema.parse(input.intake);
  const classification = PipelineClassificationEnvelopeSchema.parse(input.classification);
  const comparisons = (input.authorizedSourceComparisons ?? []).map((comparison) =>
    AuthorizedSourceComparisonSchema.parse(comparison));
  const ledger = extractEvidence(intake, { preserveOutcomeDeclarations: true });
  const sourceById = new Map(intake.sources.map(({ artifact }) => [artifact.id, artifact]));
  const expectedTaskHash = intake.request === null ? null : hashText(intake.request);
  const expectedBindings = intake.sources.map(({ artifact }) => ({ id: artifact.id, hash: artifact.hash }));
  const actualBindings = classification.binary.inputBinding.sourceBindings;
  if (classification.binary.inputBinding.taskHash !== expectedTaskHash
    || actualBindings.length !== expectedBindings.length
    || actualBindings.some((binding, index) => binding.id !== expectedBindings[index]?.id
      || binding.hash !== expectedBindings[index]?.hash)) {
    throw new SourceError("Classification input bindings do not match the independently validated original intake.");
  }
  for (const feature of classification.binary.matchedFeatures) {
    if (feature.source !== "source") continue;
    const artifact = sourceById.get(feature.citation.sourceId ?? "");
    if (artifact === undefined || feature.citation.range === null) {
      throw new SourceError("A classifier source citation does not bind to an original source.");
    }
    createSourceIndex(artifact.content).slice(feature.citation.range);
  }
  const sourceMatches = withExactContentMatches(
    deriveSourceMatches(
      ledger.evidence,
      intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name })),
    ),
    (input.exactSourceBlocks ?? []).map((block) => TextSchema.parse(block)),
    intake.sources.map(({ artifact }) => ({ id: artifact.id, content: artifact.content })),
  );
  const diagnostics = intake.sources.map(({ artifact }) => {
    const sourceEvidence = ledger.evidence.filter((span) => span.artifactId === artifact.id);
    const sourceWarnings = ledger.warnings.filter((warning) => warning.source.artifactId === artifact.id);
    const sourceLedger = {
      ...ledger,
      intake: { ...ledger.intake, sources: intake.sources.filter(({ artifact: candidate }) => candidate.id === artifact.id) },
      evidence: sourceEvidence,
      ranking: ledger.ranking.filter((entry) => sourceEvidence.some((span) => span.id === entry.evidenceId)),
      warnings: sourceWarnings,
    };
    const facts = parseDiagnosticFacts(sourceLedger);
    return {
      sourceId: artifact.id,
      target: facts.target,
      supported: facts.supported,
      complete: facts.complete,
      completenessReason: facts.completenessReason,
      failures: facts.failures.map((failure) => ({
        failureId: intake.sources.length === 1 ? failure.id : `failure:${artifact.id}:${failure.id.split(":").at(-1) ?? "1"}`,
        sourceId: failure.sourceId,
        evidenceIds: failure.evidenceIds,
        citations: failure.evidenceIds.flatMap((id) => {
          const span = sourceEvidence.find((candidate) => candidate.id === id);
          return span === undefined ? [] : [{ artifactId: span.artifactId, range: span.range }];
        }),
        messages: failure.messages,
        exceptionTypes: failure.exceptionTypes,
        assertions: failure.assertions,
        frames: failure.frames,
        nestedCauses: failure.nestedCauses,
        causalSignals: failure.causalSignals,
      })),
      reportedFailureCount: { ...facts.reportedFailureCount, unit: countUnit(artifact.content) },
      parsedFailureCount: facts.parsedFailureCount,
      command: facts.metadata.command,
      exitCode: facts.metadata.exitCode,
    };
  });
  const contradictions = intake.sources.flatMap(({ artifact }) => parseContradictionDeclarations(artifact));
  const failures = diagnostics.flatMap(({ failures: sourceFailures }) => sourceFailures.map(({ failureId, sourceId }) => ({ failureId, sourceId })));
  const citations = ledger.evidence.map((span) => ({ artifactId: span.artifactId, range: span.range }));
  const scopes = intake.sources.map(({ artifact }) => ({
    sourceId: artifact.id,
    sourceHash: artifact.hash,
    kind: "whole-source" as const,
    range: null,
  }));
  const evidence = ledger.evidence.map((span) => ({
    id: span.id,
    sourceId: span.artifactId,
    category: span.category,
    range: span.range,
    hash: span.hash,
  }));
  const completeness = assessCompleteness(ledger);
  const projection = {
    evidence,
    diagnostics: { method: "original-diagnostics-v1" as const, sources: diagnostics },
    completeness: {
      method: "original-completeness-v1" as const,
      status: completeness.status,
      sources: completeness.sources.map((source) => ({
        ...source,
        countUnit: countUnit(sourceById.get(source.sourceId)?.content ?? ""),
      })),
    },
    sourceMatches: {
      method: "original-source-matches-v1" as const,
      status: sourceMatches.status,
      matches: sourceMatches.matches.map((match) => ({ ...match, association: "name-only" as const })),
      unmatchedEvidenceIds: sourceMatches.unmatchedEvidenceIds,
      exactContentMatches: sourceMatches.exactContentMatches.map((match) => ({ ...match, association: "exact-content" as const })),
      coverage: sourceMatches.coverage,
      exactContentCoverage: sourceMatches.exactContentCoverage,
      unavailable: false as const,
      unavailableReason: null,
    },
    contradictions: {
      method: "original-contradictions-v1" as const,
      declarations: contradictions,
    },
    repetition: deriveRepetitionCandidates(
      intake.sources.map(({ artifact }) => ({ id: artifact.id, content: artifact.content })),
      ledger.evidence,
    ),
    scopes,
    missingFacts: input.sufficiency === undefined
      ? { status: "unavailable" as const, reason: "No independently supplied sufficiency report was provided to the original-source adapter." }
      : { status: "available" as const, report: deriveMissingFacts(input.sufficiency) },
  };
  return OriginalAnalysisSchema.parse({
    schemaVersion: 1,
    analysisVersion: "analysis-v1",
    task: intake.request === null
      ? { presence: "absent", hash: null }
      : { presence: "present", hash: expectedTaskHash },
    sources: intake.sources.map(({ artifact }) => ({ sourceId: artifact.id, hash: artifact.hash })),
    routing: classification.routing.kind,
    citations,
    failures,
    observationIds: [
      ...ledger.evidence.map((span) => span.id),
      ...failures.map(({ failureId }) => failureId),
      ...contradictions.map(({ declarationId }) => declarationId),
    ],
    ...(comparisons.length === 0 ? {} : { authorizedSourceComparisons: comparisons }),
    projection,
  });
}
