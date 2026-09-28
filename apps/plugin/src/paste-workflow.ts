import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { classifyArtifact } from "@context-overflow/classifiers";
import {
  DeveloperSignalSchema,
  HashSchema,
  INTAKE_LIMITS,
  IntakeOutputSchema,
  IdentifierSchema,
  RetrievalHandleSchema,
  TextSchema,
  countTokens,
  hashText,
  sliceSource,
  sourceLines,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import { ingest, LocalFileScope } from "@context-overflow/intake";
import { assessModelSelection, ModelSelectionResultSchema } from "@context-overflow/model-selection";
import type { ModelReviewView, ModelSelectionRequest, ModelSelectionStageOptions } from "@context-overflow/model-selection";
import type { ValidatedPreparation } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import {
  AddedEvidenceSchema,
  ReviewBindingSchema,
  addEvidenceReview,
  createReceiptSummary,
  evidenceCoverageMissing,
  evidenceCoverageNextActions,
  evidenceCoverageStatement,
  intakeWithEvidence,
  loadReview,
  PipelineReceiptProjectionSchema,
  projectPipelineSummary,
} from "@context-overflow/review";
import type { DeveloperSignal, IntakeOutput, SufficiencyReport } from "@context-overflow/core";
import type { ContextPipelineProjectionContext, EvidenceCoverageReceipt, ReceiptSummary, ReviewBinding, ValidatedReview } from "@context-overflow/review";
import type { AddedEvidence } from "@context-overflow/review";
import type { CopilotPastedTextSource, ExpandedCopilotPastedTextPrompt } from "./paste-attachment.js";
import { defaultCopilotHome, stripCopilotHostContext } from "./paste-attachment.js";
import {
  MAX_IN_SCOPE_FILES,
  findInScopeCopies,
  findInScopeFileReferences,
  inScopeFileRecord,
  inScopeReferenceNote,
  loadInScopeFiles,
  loadRecordedInScopeFile,
  loadPanelFile,
  removeInScopeCopies,
} from "./in-scope-files.js";
import type { InScopeFile, InScopeFileRecord, PanelFile } from "./in-scope-files.js";
import { listWorkspaceFiles } from "./workspace-files.js";
import type { WorkspaceFileListing } from "./workspace-files.js";
import type { WriteGateEnforcement } from "./write-gate.js";
import {
  createPluginEvidenceCoveragePorts,
  preparePipelineReview,
} from "./pipeline-composition.js";
import { openAutomaticPasteAudit } from "./telemetry.js";
import type { AutomaticPasteAuditOptions, AutomaticPasteAuditRecorder } from "./telemetry.js";

export const AUTOMATIC_PASTE_MIN_LINES = 40;
export const AUTOMATIC_PASTE_MIN_TOKENS = 1_000;

const PASTED_TEXT_FILE = /^pasted-text-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.txt$/;
const MAX_WITHHELD_ATTACHMENTS = 256;
const WithheldAttachmentsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  names: z.array(z.string().regex(PASTED_TEXT_FILE)).max(MAX_WITHHELD_ATTACHMENTS),
});

const DEFAULT_REQUEST = "Diagnose the failure represented by the pasted content.";
const AUTOMATIC_ARTIFACT_TYPES: ReadonlySet<string> = new Set([
  "test-output",
  "build-output",
  "stack-trace",
  "log",
  "source",
  "diff",
  "issue",
]);
const EVIDENCE_LINE_PREFIX = /^(?:error|fatal|warn(?:ing)?|info|debug|trace|fail(?:ed|ure)?|exception|traceback|expected|actual|assert(?:ion)?)(?:\b|:)/i;

const CanvasPipelineFindingSchema = z.strictObject({
  findingId: z.string().min(1),
  detectorId: z.string().min(1),
  category: z.enum(["gap", "conflict"]),
  requirementId: z.string().nullable(),
  factKind: z.string().nullable(),
});
const CanvasPipelineSummarySchema = PipelineReceiptProjectionSchema.extend({
  cq: PipelineReceiptProjectionSchema.shape.cq.extend({
    findings: z.array(CanvasPipelineFindingSchema).max(256),
  }),
});

const SummarySchema = z.strictObject({
  lineCount: z.number().int().positive(),
  sourceCount: z.number().int().positive(),
  percent: z.number().min(0).max(100),
  verdict: z.enum(["invalid", "insufficient", "partial", "sufficient"]),
  decision: z.enum(["proceed", "gather-more-evidence"]),
  readiness: z.enum(["unvalidated", "ready", "needs-evidence", "blocked"]),
  statement: z.string().min(1),
  originalTokens: z.number().int().nonnegative(),
  preparedTokens: z.number().int().nonnegative(),
  savedTokens: z.number().int().nonnegative(),
  savedPercent: z.number().int().min(0).max(100),
  missing: z.array(z.string().min(1)),
  namedButAbsent: z.array(z.string().min(1)),
  signals: z.array(DeveloperSignalSchema).max(7).default([]),
  selectedSignal: DeveloperSignalSchema.nullable().default(null),
  suggestedPrompt: z.string().min(1).max(8 * 1024 * 1024).default("Suggested prompt pending regeneration."),
  suggestions: z.array(z.string().min(1)).min(1).max(4).default([
    "Review the prepared context and provenance, then continue only if it matches the task you intended.",
  ]),
  tokenizer: z.string().min(1),
  tokenMethod: z.enum(["exact", "estimate"]),
  workflow: z.strictObject({
    label: z.enum(["ci_failure", "bug_fix"]),
    confidence: z.number().min(0).max(1),
    ambiguous: z.boolean(),
    reason: z.string().min(1),
  }).optional(),
  pipeline: CanvasPipelineSummarySchema.optional(),
  modelSelection: ModelSelectionResultSchema.optional(),
});

const LegacyAutomaticPasteStateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  stage: z.enum(["awaiting-decision", "active", "completed", "cancelled"]),
  anchor: RetrievalHandleSchema,
  binding: ReviewBindingSchema,
  request: z.string().min(1).max(16 * 1024),
  sourceCount: z.number().int().positive().max(32),
  lineCount: z.number().int().positive(),
  summary: SummarySchema,
  decisionAt: z.iso.datetime().nullable(),
});

const InScopeFileRecordSchema = z.strictObject({
  kind: z.enum(["attachment", "workspace"]),
  path: z.string().min(1).max(4096),
  displayName: z.string().min(1).max(1024),
  hash: HashSchema,
  firstLine: z.number().int().positive(),
  lastLine: z.number().int().positive(),
  origin: z.literal("canvas").optional(),
  pastedCopy: z.literal(true).optional(),
});

// The exact prompt the user sent from the review panel; nothing else is released while active.
const DispatchSchema = z.strictObject({
  promptDigest: HashSchema,
});

// Files the panel attaches to the next send, as of the latest rescore. `locator` is a workspace
// path or `upload:<file>` for a file uploaded into the panel.
const CanvasAttachmentSchema = z.strictObject({
  path: z.string().min(1).max(1024),
  lines: z.number().int().positive(),
  locator: z.string().min(1).max(1024).optional(),
  mode: z.enum(["attach", "reduce"]).optional(),
  hash: HashSchema.optional(),
  sourceId: IdentifierSchema.optional(),
});

export const PipelineAutomaticPasteStateSchema = z.strictObject({
  schemaVersion: z.literal(2),
  stage: z.enum(["awaiting-decision", "active", "completed", "cancelled"]),
  anchor: RetrievalHandleSchema,
  binding: ReviewBindingSchema,
  request: z.string().min(1).max(16 * 1024),
  sourceCount: z.number().int().positive().max(32),
  lineCount: z.number().int().positive(),
  summary: SummarySchema,
  decisionAt: z.iso.datetime().nullable(),
  // Files the user put in scope with "+"; source `in-scope-file-<n>` stands for entry n.
  inScopeFiles: z.array(InScopeFileRecordSchema).max(INTAKE_LIMITS.maxSources).optional(),
  canvasAttachments: z.array(CanvasAttachmentSchema).max(MAX_IN_SCOPE_FILES).optional(),
  // The workspace this review reads files from, restored when the extension restarts.
  sourceRoot: z.string().min(1).max(4096).optional(),
  dispatch: DispatchSchema.optional(),
  pipeline: z.strictObject({
    assessmentDigest: HashSchema,
    assessmentVersion: z.literal(1),
    projectionDigest: HashSchema,
    projectionVersion: z.literal(1),
    projectionKind: z.enum(["automatic-conversation", "configured-handoff", "manual"]),
    taskHash: HashSchema.nullable(),
    classification: z.enum(["ci_failure", "bug_fix"]).nullable(),
    routing: z.enum(["ci-failure", "bug-fix"]).nullable(),
    classifierVersion: z.literal("binary-workflow-rules-v2"),
    policyVersion: z.string().min(1).max(128),
    reviewGeneration: z.uuid(),
    reviewRevision: z.number().int().positive(),
  }).nullable(),
});

const StateSchema = z.union([LegacyAutomaticPasteStateSchema, PipelineAutomaticPasteStateSchema]);

export type AutomaticPasteSummary = z.infer<typeof SummarySchema>;
export type AutomaticPasteState = z.infer<typeof StateSchema>;

export const AutomaticPasteContinueRequestSchema = z.strictObject({
  binding: ReviewBindingSchema,
  projectionDigest: HashSchema,
  prompt: TextSchema.min(1).max(8 * 1024 * 1024).optional(),
  /** Files attached in the review panel: workspace paths or `upload:<file>` locators. */
  attachments: z.array(z.string().min(1).max(1024)).max(MAX_IN_SCOPE_FILES).optional(),
});
export type AutomaticPasteContinueRequest = z.infer<typeof AutomaticPasteContinueRequestSchema>;

const WorkspaceLocatorsSchema = z.array(z.string().min(1).max(1024)).max(MAX_IN_SCOPE_FILES);
const UPLOAD_LOCATOR = /^upload:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-([^\\/:\0]{1,128})$/;
const MAX_UPLOAD_BYTES = 1024 * 1024;

export interface AutomaticPasteAttachment {
  readonly type: "file";
  readonly path: string;
  readonly displayName: string;
}

export type AutomaticPasteDispatch = (
  prompt: string,
  attachments: readonly AutomaticPasteAttachment[],
) => Promise<void>;

/** One file shown as an attachment chip in the review panel. */
export interface PanelAttachmentChip {
  readonly locator: string;
  readonly path: string;
  readonly lines: number;
  /** `attach` sends the file unchanged; `reduce` sends its reduced copy. */
  readonly mode: "attach" | "reduce";
}

export type AutomaticPasteCapture = Pick<ExpandedCopilotPastedTextPrompt, "request" | "sources">;

function isAutomaticPasteCapture(
  capture: AutomaticPasteCapture | readonly CopilotPastedTextSource[],
): capture is AutomaticPasteCapture {
  return !Array.isArray(capture);
}

export type AutomaticPastePromptResult =
  | { kind: "pass" }
  | { kind: "review"; modifiedPrompt: string; additionalContext: string; summary: AutomaticPasteSummary }
  | { kind: "reminder"; modifiedPrompt: string; additionalContext: string; summary: AutomaticPasteSummary };

export interface AutomaticPasteTiming {
  readonly operation: "handle-prompt";
  readonly totalMs: number;
  readonly stages: Readonly<Record<string, number>>;
}

export interface AutomaticPasteWorkflowOptions {
  readonly onTiming?: (timing: AutomaticPasteTiming) => void;
  readonly telemetry?: Omit<AutomaticPasteAuditOptions, "workflowRoot">;
  readonly sourceRoot?: string;
  /** Copilot's home directory, used to read files attached with "+"; defaults to COPILOT_HOME. */
  readonly copilotHome?: string;
  /** Optional downstream stage; no selector or host/model calls are enabled by default. */
  readonly modelSelection?: ModelSelectionStageOptions;
}

export function enforceActiveAutomaticWriteGate(
  summary: Pick<AutomaticPasteSummary, "percent" | "verdict">,
): WriteGateEnforcement {
  if (summary.verdict === "invalid" || summary.verdict === "insufficient") {
    return {
      decision: "deny",
      message: `Context Overflow blocked this file or repository change: the user sent this prompt with ${summary.percent}% ${summary.verdict} evidence. Do not retry, work around this block, or open Context Overflow canvases, tools or session files. Answer from the prompt and attachments you already have: explain the fix and show it as a suggested diff or code block so the user can apply it.`,
    };
  }
  if (summary.verdict === "partial") {
    return {
      decision: "caution",
      message: `The user explicitly chose to continue with ${summary.percent}% partial evidence. Keep the recorded gaps explicit and do not infer missing facts.`,
    };
  }
  return { decision: "allow" };
}

/**
 * The exact Evidence Coverage report this state's gate enforced, for telemetry only. It is
 * read from the saved state rather than the store, so gating stays free of extra reads, and
 * it is withheld unless the displayed score and the reviewed binding cite the same report.
 */
function gatedEvidenceCoverage(state: AutomaticPasteState): EvidenceCoverageReceipt | undefined {
  const coverage = state.summary.pipeline?.evidenceCoverage;
  if (coverage === undefined || !("pipeline" in state.binding)) return undefined;
  const bound = state.binding.pipeline.evidenceCoverage;
  return bound?.reportDigest === coverage.reportDigest ? coverage : undefined;
}

function defaultTimingSink(timing: AutomaticPasteTiming): void {
  if (process.env.CONTEXT_OVERFLOW_TIMING !== "1") return;
  process.stderr.write(`[context-overflow timing] ${JSON.stringify(timing)}\n`);
}

function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split(/\r\n|\n|\r/).length;
}

export function selectActedSignal(receipt: ReceiptSummary): DeveloperSignal | null {
  const signals = new Map(receipt.signals.signals.map((signal) => [signal.id, signal]));
  const actionable = (id: DeveloperSignal["id"]) => {
    const candidate = signals.get(id);
    return candidate?.status === "present" || candidate?.status === "partial" || candidate?.status === "absent"
      ? candidate
      : null;
  };
  if (receipt.signals.signals.some((signal) => signal.id === "CQ-05" && signal.status === "present")) return actionable("CQ-05");
  if (receipt.signals.signals.some((signal) => signal.id === "CQ-04" && signal.status === "present")) return actionable("CQ-04");
  if ((receipt.warningCounts["truncated-input"] ?? 0) > 0) return actionable("CQ-03");
  const needsEvidence = receipt.schemaVersion === 2
    ? receipt.evidenceCoverage.action === "block"
    : receipt.gate.decision === "gather-more-evidence";
  if (needsEvidence) return actionable("CQ-06") ?? actionable("CQ-03");
  for (const id of ["CQ-01", "CQ-02", "CQ-07"] as const) {
    const candidate = actionable(id);
    if (candidate !== null) return candidate;
  }
  return null;
}

function omissionNote(document: ValidatedPreparation["document"], transformationId: string): string {
  const transformation = document.context.transformations.find((record) => record.id === transformationId);
  if (transformation?.operation === "collapse-repetition") {
    return `\n[${transformation.occurrenceCount - 1} additional exact repeated copies omitted.]\n`;
  }
  if (transformation?.operation === "fold-success") return "\n[Successful boilerplate omitted.]\n";
  if (transformation?.operation === "reduce-boilerplate") return "\n[Formatting boilerplate omitted.]\n";
  if (transformation?.operation === "scope-omission") return "\n[Content outside the selected scope omitted.]\n";
  return "\n[Reversible content omission.]\n";
}

const IN_SCOPE_SOURCE_ID = /^in-scope-file-(\d+)$/;

function inScopeSourceId(index: number): string {
  return `in-scope-file-${index + 1}`;
}

function inScopeReferencesFor(
  intake: IntakeOutput,
  records: readonly InScopeFileRecord[],
): Map<string, InScopeFileRecord> {
  const references = new Map<string, InScopeFileRecord>();
  for (const { artifact } of intake.sources) {
    const index = Number(IN_SCOPE_SOURCE_ID.exec(artifact.id)?.[1] ?? 0) - 1;
    const record = records[index];
    if (record !== undefined && hashText(artifact.content) === record.hash) references.set(artifact.id, record);
  }
  return references;
}

function reducedSourceText(
  artifact: IntakeOutput["sources"][number]["artifact"],
  document: ValidatedPreparation["document"],
): string {
  return document.mappings
    .filter((mapping) => mapping.source.artifactId === artifact.id)
    .map((mapping) => mapping.kind === "retained"
      ? sliceSource(artifact.content, mapping.source.range)
      : omissionNote(document, mapping.transformationId))
    .join("")
    .trim();
}

// Logs and other text attached in the review panel travel as their reduced copy.
const PANEL_REDUCED_SOURCE_ID = /^attached-file-\d+$/;

function suggestedPromptForData(
  intake: IntakeOutput,
  document: ValidatedPreparation["document"],
  references: ReadonlyMap<string, InScopeFileRecord> = new Map(),
): string {
  const evidence = intake.sources.filter(({ artifact }) =>
    !references.has(artifact.id) && !PANEL_REDUCED_SOURCE_ID.test(artifact.id));
  const sections = evidence.map(({ artifact }) => {
    const content = reducedSourceText(artifact, document);
    return evidence.length === 1
      ? content
      : `${artifact.name}:\n${content}`;
  });
  // The model already has these files through "+" or the panel, so the prompt names them
  // instead of repeating the pasted copy. A panel file that was never pasted is just attached.
  const notes = intake.sources.flatMap(({ artifact }) => {
    const record = references.get(artifact.id);
    return record === undefined || (record.origin === "canvas" && record.pastedCopy !== true)
      ? [] : [inScopeReferenceNote(record)];
  });
  return [
    intake.request ?? DEFAULT_REQUEST,
    "",
    "Evidence:",
    [...sections, ...notes].join("\n\n"),
  ].join("\n").trim();
}

function suggestedPromptFor(preparation: ValidatedPreparation, receipt: ReceiptSummary): string {
  return receipt.pipeline?.projection.text
    ?? suggestedPromptForData(preparation.root.intake, preparation.document);
}

function originalPromptFor(preparation: ValidatedPreparation): string {
  return [
    preparation.root.intake.request ?? DEFAULT_REQUEST,
    ...preparation.root.intake.sources.map(({ artifact }) => artifact.content),
  ].join("\n\n");
}

function editedEvidenceFor(prompt: string, request: string): string {
  const generatedPrefix = `${request}\n\nEvidence:\n`;
  return prompt.startsWith(generatedPrefix)
    ? prompt.slice(generatedPrefix.length)
    : prompt;
}

function projectionFactoryFor(
  intake: IntakeOutput,
  records: readonly InScopeFileRecord[] = [],
): (context: ContextPipelineProjectionContext) => {
  kind: "automatic-conversation";
  policyVersion: string;
  textHash: string;
  text: string;
} {
  const references = inScopeReferencesFor(intake, records);
  return (context) => {
    const text = suggestedPromptForData(
      intake,
      context.optimization.noise.preparedContext,
      references,
    );
    return {
      kind: "automatic-conversation",
      policyVersion: "projection-v1",
      textHash: hashText(text),
      text,
    };
  };
}

export function isAutomaticPaste(prompt: string): boolean {
  const { content } = splitRequestAndContent(prompt);
  if (countLines(content) < AUTOMATIC_PASTE_MIN_LINES
    && countTokens(content, utf8EstimateTokenizer).count < AUTOMATIC_PASTE_MIN_TOKENS) return false;
  return classifyArtifact(content).candidates
    .some((candidate) => AUTOMATIC_ARTIFACT_TYPES.has(candidate.type));
}

function splitRequestAndContent(prompt: string): { request: string; content: string } {
  const lines = [...sourceLines(prompt)];
  const first = lines.findIndex((line) => line.text.trim().length > 0);
  if (first === -1) {
    return { request: DEFAULT_REQUEST, content: prompt };
  }
  const firstLine = lines[first];
  if (firstLine === undefined) {
    return { request: DEFAULT_REQUEST, content: prompt };
  }
  const blank = lines.findIndex((line, index) => index > first && line.text.trim().length === 0);
  const blankLine = blank === first + 1 ? lines[blank] : undefined;
  const candidateEndOffset = blankLine?.start ?? lines[first + 1]?.start ?? firstLine.end;
  const candidate = prompt.slice(firstLine.start, candidateEndOffset).trim();
  const looksLikeRequest = candidate.length <= 1_000
    && (/[?]$/.test(candidate)
      || /\b(?:analy[sz]e|debug|diagnose|explain|find|fix|help|implement|investigate|review|summarize|what|why|how)\b/i.test(candidate));
  const candidateHasEvidence = classifyArtifact(candidate).candidates
    .some((entry) => AUTOMATIC_ARTIFACT_TYPES.has(entry.type))
    || EVIDENCE_LINE_PREFIX.test(candidate)
    || /^fix\s*:/i.test(candidate);
  if (!looksLikeRequest || candidateHasEvidence) {
    return { request: DEFAULT_REQUEST, content: prompt };
  }
  const contentStart = blankLine?.next ?? firstLine.next;
  const content = prompt.slice(contentStart);
  return content.trim().length > 0
    ? { request: candidate, content }
    : { request: DEFAULT_REQUEST, content: prompt };
}

function projectCanvasPipelineSummary(summary: NonNullable<ReceiptSummary["pipeline"]>): z.infer<typeof CanvasPipelineSummarySchema> {
  const projected = projectPipelineSummary(summary);
  return CanvasPipelineSummarySchema.parse({
    ...projected,
    cq: {
     ...projected.cq,
     findings: summary.cq.findings.map(({ findingId, detectorId, category, requirementId, factKind }) => ({
       findingId, detectorId, category, requirementId, factKind,
     })),
    },
  });
}

type SufficiencyRequirement = SufficiencyReport["requirements"][number];

function compactRequirement(requirement: SufficiencyRequirement): string {
  const actionById: Record<SufficiencyRequirement["id"], string> = {
    "failure-signal": "Add the log or test output that shows the failure.",
    "failure-type": "Add the exception type or diagnostic code.",
    "failure-location": "Add a stack trace or compiler diagnostic with file and line.",
    "causal-chain": "Add the inner exception or diagnostic output that identifies the cause.",
    "implicated-source": "Add the source files named by the failure.",
    reproduction: "Add the command, flags, and environment used to reproduce it.",
    "task-target": "Name the file, module, or component this work applies to.",
    "task-oracle": "State the expected behaviour, acceptance criteria, or the test that should pass.",
    "task-constraints": "State what must not break, or confirm there is no such limit.",
  };
  const labelById: Record<SufficiencyRequirement["id"], string> = {
    "failure-signal": "Failure signal",
    "failure-type": "Failure type",
    "failure-location": "Failure location",
    "causal-chain": "Failure cause",
    "implicated-source": "Named source files",
    reproduction: "Reproduction command",
    "task-target": "Where the work applies",
    "task-oracle": "How we will know it is done",
    "task-constraints": "What must not break",
  };
  return `${labelById[requirement.id]} - ${requirement.status === "partial" ? "Incomplete." : "Missing."} ${actionById[requirement.id]}`;
}

function summaryFor(receipt: ReceiptSummary, preparation: ValidatedPreparation, lineCount: number, sourceCount: number): AutomaticPasteSummary {
  const suggestedPrompt = suggestedPromptFor(preparation, receipt);
  const originalPrompt = originalPromptFor(preparation);
  const originalTokens = countTokens(originalPrompt, utf8EstimateTokenizer).count;
  const preparedTokens = countTokens(suggestedPrompt, utf8EstimateTokenizer).count;
  const savedTokens = Math.max(0, originalTokens - preparedTokens);
  const savedPercent = originalTokens === 0 ? 0 : Math.round(savedTokens / originalTokens * 100);
  const pipelineReceipt = receipt.schemaVersion === 2;
  const percent = pipelineReceipt
    ? receipt.evidenceCoverage.coverage
    : receipt.gate.sufficiency.percent;
  const displayedPercent = percent ?? 0;
  const verdict = pipelineReceipt
    ? receipt.evidenceCoverage.verdict
    : receipt.gate.sufficiency.verdict;
  const namedButAbsent = pipelineReceipt
    ? receipt.pipeline.cq.missingFacts.facts.flatMap(({ kind, reference }) =>
        kind === "source-reference" && reference !== null ? [reference] : [])
    : receipt.gate.sufficiency.namedButAbsent.map((entry) => entry.reference);
  const scoreActions = pipelineReceipt
    ? evidenceCoverageNextActions(receipt.evidenceCoverage)
    : [];
  const suggestions = [
    verdict === "insufficient" || verdict === "invalid"
      ? "Add missing evidence to the prompt, then rescore."
      : "Review the reduced prompt, then continue when it matches the task.",
    ...scoreActions,
    ...(namedButAbsent.length > 0 ? [`Attach the named files: ${namedButAbsent.join(", ")}.`] : []),
  ].slice(0, 4);
  return SummarySchema.parse({
    lineCount,
    sourceCount,
    percent: displayedPercent,
    verdict,
    decision: receipt.gate.decision,
    readiness: receipt.readiness.status,
    statement: pipelineReceipt
      ? evidenceCoverageStatement(receipt.evidenceCoverage)
      : receipt.gate.sufficiency.statement,
    originalTokens,
    preparedTokens,
    savedTokens,
    savedPercent,
    missing: pipelineReceipt
      ? evidenceCoverageMissing(receipt.evidenceCoverage)
      : receipt.gate.sufficiency.requirements
        .filter((requirement) => requirement.status !== "present")
        .map(compactRequirement),
    namedButAbsent,
    signals: receipt.signals.signals,
    selectedSignal: selectActedSignal(receipt),
    suggestedPrompt,
    suggestions: suggestions.length > 0 ? suggestions : [
      "Review the prepared context and provenance, then continue only if it matches the task you intended.",
    ],
    tokenizer: `${receipt.tokenChange.after.tokenizer.name} v${receipt.tokenChange.after.tokenizer.version}`,
    tokenMethod: receipt.tokenChange.after.tokenizer.method,
    workflow: receipt.workflow,
    ...(receipt.schemaVersion === 1 ? {} : { pipeline: projectCanvasPipelineSummary(receipt.pipeline) }),
  });
}

function reviewPrompt(summary: AutomaticPasteSummary, request: string): string {
  const gaps = summary.missing.length === 0
    ? ["- No evidence-class gaps were detected."]
    : summary.missing.map((gap) => `- ${gap}`);
  const named = summary.namedButAbsent.length === 0
    ? []
    : ["Files named by the evidence but not supplied:", ...summary.namedButAbsent.map((name) => `- ${name}`)];
  return [
    "[CONTEXT OVERFLOW - AUTOMATIC PASTE REVIEW]",
    `The user's ${summary.lineCount}-line paste was intercepted before model processing.`,
    `Original task: ${request}`,
    `Evidence Coverage: ${summary.percent}% (${summary.verdict}).`,
    summary.statement,
    `Verdict: ${summary.verdict}; gate decision: ${summary.decision}; readiness: ${summary.readiness}.`,
    `Estimated context: ${summary.originalTokens} -> ${summary.preparedTokens} tokens; reduced by ${summary.savedTokens} (${summary.savedPercent}%).`,
    ...(summary.savedTokens === 0
      ? ["Reduction note: No safe whole-line omission was available; protected evidence was retained byte-exact."]
      : []),
    `Estimator: ${summary.tokenizer}; method: ${summary.tokenMethod}. These are context estimates, not actual model usage.`,
    "Evidence gaps:",
    ...gaps,
    ...named,
    "A Context Overflow review panel is open. Do not diagnose the original task or perform durable actions yet.",
    "Wait for the user's decision in the review panel.",
  ].join("\n");
}

function reviewContext(): string {
  return [
    "Context Overflow intercepted the large paste before it entered model context.",
    "The visible user message contains only the bounded receipt summary.",
    "Do not infer a root cause from missing evidence and do not perform durable actions before the user chooses in the review panel.",
    "Report the sufficiency score and original-to-prepared token estimate, then wait for the review panel decision.",
  ].join(" ");
}

function viewFor(state: AutomaticPasteState): AutomaticPasteState {
  return StateSchema.parse(state);
}

function assertRecordedProjection(state: AutomaticPasteState): void {
  const advice = state.summary.modelSelection;
  if (advice !== undefined && (advice.binding.promptDigest !== hashText(state.summary.suggestedPrompt)
    || advice.binding.reviewGeneration !== state.binding.generation
    || advice.binding.reviewRevision !== state.binding.revision
    || advice.inputTokens.count !== countTokens(state.summary.suggestedPrompt, utf8EstimateTokenizer).count
    || !isDeepStrictEqual(advice.inputTokens.tokenizer, utf8EstimateTokenizer.descriptor))) {
    throw new Error("The model advice is not bound to this suggested prompt and review.");
  }
  if (state.schemaVersion !== 2 || state.pipeline === null) return;
  if (hashText(state.summary.suggestedPrompt) !== state.pipeline.projectionDigest) {
    throw new Error("The recorded displayed projection does not match its binding.");
  }
}

function capturedEvidence(source: CopilotPastedTextSource): AddedEvidence {
  return AddedEvidenceSchema.parse({
    id: IdentifierSchema.parse(source.id),
    name: TextSchema.parse(source.name),
    content: TextSchema.parse(source.content),
  });
}

function anonymousEvidence(id: string, content: string): AddedEvidence {
  return AddedEvidenceSchema.parse({ id, name: "pasted-text", content });
}

function sourceCapture(
  prompt: string,
  capture: AutomaticPasteCapture | readonly CopilotPastedTextSource[] | undefined,
): { request: string; sources: AddedEvidence[] } {
  const supplied = capture === undefined
    ? []
    : isAutomaticPasteCapture(capture) ? capture.sources.map(capturedEvidence) : capture.map(capturedEvidence);
  if (supplied.length > 0) {
    const request = capture !== undefined && isAutomaticPasteCapture(capture)
      ? capture.request === null ? DEFAULT_REQUEST : capture.request
      : splitRequestAndContent(prompt).request;
    return { request, sources: supplied };
  }
  const split = splitRequestAndContent(prompt);
  return { request: split.request, sources: [anonymousEvidence("chat-paste-1", split.content)] };
}

async function ingestCaptured(request: string, sources: readonly AddedEvidence[]) {
  if (sources.length > INTAKE_LIMITS.maxSources) {
    throw new Error("The captured source count exceeds the automatic paste limit.");
  }
  const intake = await ingest({
    sources: sources.map(({ id, content }) => ({ kind: "text" as const, id, content })),
    request,
  });
  return IntakeOutputSchema.parse({
    ...intake,
    sources: intake.sources.map((source, index) => {
      const captured = sources[index];
      if (captured === undefined) throw new Error("Captured source order changed during intake.");
      return {
        ...source,
        artifact: {
          ...source.artifact,
          name: captured.name,
          metadata: {
            ...source.artifact.metadata,
            origin: IN_SCOPE_SOURCE_ID.test(captured.id) ? "in-scope-file" : "authorized-attachment",
            fileName: captured.name,
          },
        },
      };
    }),
  });
}

/**
 * CQ-01: a pasted block that is a whole copy of a file the user put in scope with "+" becomes
 * that file's own source, so the exact-content match is recorded and the prompt can name the
 * file and line range instead of repeating it. `present` lists sources the review already has.
 */
function separateInScopeCopies(
  sources: readonly AddedEvidence[],
  files: ReadonlyMap<number, InScopeFile>,
  present: ReadonlySet<string> = new Set(),
): AddedEvidence[] {
  if (files.size === 0) return [...sources];
  const indexOf = new Map([...files].map(([index, file]) => [file, index] as const));
  const evidence: AddedEvidence[] = [];
  const references = new Map<number, AddedEvidence>();
  for (const source of sources) {
    const copies = findInScopeCopies(source.content, [...files.values()]);
    if (copies.length === 0) {
      evidence.push(source);
      continue;
    }
    const remainder = removeInScopeCopies(source.content, copies);
    if (remainder.trim().length > 0) evidence.push(AddedEvidenceSchema.parse({ ...source, content: remainder }));
    for (const { file } of copies) {
      const index = indexOf.get(file);
      if (index === undefined || references.has(index) || present.has(inScopeSourceId(index))) continue;
      references.set(index, AddedEvidenceSchema.parse({
        id: inScopeSourceId(index),
        name: file.displayName,
        content: file.content,
      }));
    }
  }
  return [...evidence, ...[...references].sort(([left], [right]) => left - right).map(([, source]) => source)];
}

function recordedInScopeFiles(state: AutomaticPasteState): readonly InScopeFileRecord[] {
  return state.schemaVersion === 2 ? state.inScopeFiles ?? [] : [];
}

function inScopeOptions(intake: IntakeOutput, records: readonly InScopeFileRecord[]) {
  const references = inScopeReferencesFor(intake, records);
  // Only pasted copies are exact source blocks; a panel file that was never pasted is not one.
  const exactSourceBlocks = intake.sources
    .filter(({ artifact }) => {
      const record = references.get(artifact.id);
      return record !== undefined && (record.origin !== "canvas" || record.pastedCopy === true);
    })
    .map(({ artifact }) => artifact.content);
  return exactSourceBlocks.length === 0 ? {} : { exactSourceBlocks };
}

// Host context and line endings may differ when an approved send re-enters the prompt hook.
function dispatchDigest(prompt: string): string {
  return hashText(stripCopilotHostContext(prompt).replace(/\r\n?/g, "\n"));
}

function withoutDispatch(state: AutomaticPasteState): AutomaticPasteState {
  if (state.schemaVersion !== 2 || state.dispatch === undefined) return state;
  const { dispatch: _dispatch, ...rest } = state;
  return rest;
}

// Records exactly the files the panel attaches now; earlier picks the user removed are dropped.
type CanvasAttachment = z.infer<typeof CanvasAttachmentSchema>;

// Records exactly the files the panel attaches now; earlier picks the user removed are dropped.
function withCanvasAttachments(state: AutomaticPasteState, attachments: readonly CanvasAttachment[]): AutomaticPasteState {
  if (state.schemaVersion !== 2) return state;
  const { canvasAttachments: _previous, ...rest } = state;
  return attachments.length === 0 ? rest : { ...rest, canvasAttachments: [...attachments] };
}

function sameLocators(left: readonly string[], right: readonly string[]): boolean {
  const key = (values: readonly string[]) => [...new Set(values.map((value) => value.replaceAll("\\", "/")))].sort().join("\n");
  return key(left) === key(right);
}

function uploadFileName(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? "";
  const safe = base.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^[. ]+/, "").slice(0, 128).trim();
  return safe.length === 0 ? "uploaded.txt" : safe;
}

function chipFor(locator: string, file: PanelFile): PanelAttachmentChip {
  return file.mode === "attach"
    ? { locator, path: file.file.displayName, lines: file.file.lastLine, mode: "attach" }
    : { locator, path: file.displayName, lines: file.lines, mode: "reduce" };
}

// Each Copilot attachment expansion numbers its sources from one, so a later paste into the
// same review is renumbered rather than rejected as a duplicate source.
function withDistinctIds(sources: readonly AddedEvidence[], present: ReadonlySet<string>): AddedEvidence[] {
  const taken = new Set(present);
  let next = 1;
  return sources.map((source) => {
    if (!taken.has(source.id)) {
      taken.add(source.id);
      return source;
    }
    while (taken.has(`chat-paste-${next}`)) next += 1;
    const id = `chat-paste-${next}`;
    taken.add(id);
    return AddedEvidenceSchema.parse({ ...source, id });
  });
}

function pipelineStateFor(review: ValidatedReview): NonNullable<z.infer<typeof PipelineAutomaticPasteStateSchema>["pipeline"]> {
  if (!("pipeline" in review.binding)) {
    throw new Error("The prepared review did not publish pipeline metadata.");
  }
  const classification = review.binding.pipeline.classification;
  if (!("label" in classification)) {
    throw new Error("The prepared review did not publish binary classification metadata.");
  }
  return {
    assessmentDigest: review.binding.pipeline.assessment.digest,
    assessmentVersion: review.binding.pipeline.assessment.schemaVersion,
    projectionDigest: review.binding.pipeline.projection.digest,
    projectionVersion: review.binding.pipeline.projection.schemaVersion,
    projectionKind: review.binding.pipeline.projection.kind,
    taskHash: review.binding.pipeline.task,
    classification: classification.label,
    routing: classification.routing,
    classifierVersion: classification.classifierVersion,
    policyVersion: review.binding.pipeline.policy.reductionPolicyVersion,
    reviewGeneration: review.binding.generation,
    reviewRevision: review.binding.revision,
  };
}

async function prepareAutomaticPipelineReview(
  store: FileSystemStore,
  intake: IntakeOutput,
  sourceRoot?: string,
  records: readonly InScopeFileRecord[] = [],
): Promise<ValidatedReview> {
  const sourceScope = sourceRoot === undefined
    ? undefined : await LocalFileScope.open(sourceRoot);
  return preparePipelineReview({
    store,
    intake,
    options: {
      projectionFactory: projectionFactoryFor(intake, records),
      ...inScopeOptions(intake, records),
      evidenceCoverage: createPluginEvidenceCoveragePorts(intake, {
        ...(sourceScope === undefined ? {} : { sourceScope }),
      }),
    },
  });
}

async function addAutomaticEvidenceReview(
  store: FileSystemStore,
  anchor: string,
  binding: ReviewBinding,
  evidence: AddedEvidence,
  sourceRoot?: string,
  records: readonly InScopeFileRecord[] = [],
): Promise<ValidatedReview> {
  const current = await loadReview(store, anchor, binding);
  const intake = intakeWithEvidence(current.preparation, evidence);
  const sourceScope = sourceRoot === undefined
    ? undefined : await LocalFileScope.open(sourceRoot);
  return addEvidenceReview(store, anchor, binding, evidence, {
    projectionFactory: projectionFactoryFor(intake, records),
    ...inScopeOptions(intake, records),
    evidenceCoverage: createPluginEvidenceCoveragePorts(intake, {
      ...(sourceScope === undefined ? {} : { sourceScope }),
    }),
  });
}

export class AutomaticPasteWorkflow {
  readonly #root: string;
  #sourceRoot: string | undefined;
  #restoredSourceRoot: string | undefined;
  readonly #storePath: string;
  readonly #statePath: string;
  readonly #originalPromptPath: string;
  readonly #withheldPath: string;
  readonly #uploadsPath: string;
  #loaded = false;
  #state: AutomaticPasteState | null = null;
  #tail: Promise<void> = Promise.resolve();
  #storeInstance: FileSystemStore | undefined;
  readonly #onTiming: (timing: AutomaticPasteTiming) => void;
  readonly #telemetry: Promise<AutomaticPasteAuditRecorder | null>;
  readonly #modelSelection: ModelSelectionStageOptions | undefined;
  readonly #copilotHome: string;

  constructor(root: string, options: AutomaticPasteWorkflowOptions = {}) {
    this.#root = root;
    this.#sourceRoot = options.sourceRoot;
    this.#storePath = join(root, "store");
    this.#statePath = join(root, "state.json");
    this.#originalPromptPath = join(root, "original-prompt.txt");
    this.#withheldPath = join(root, "withheld-attachments.json");
    this.#uploadsPath = join(root, "uploads");
    this.#onTiming = options.onTiming ?? defaultTimingSink;
    this.#telemetry = options.telemetry === undefined
      ? Promise.resolve(null)
      : openAutomaticPasteAudit({ ...options.telemetry, workflowRoot: root });
    this.#modelSelection = options.modelSelection;
    this.#copilotHome = options.copilotHome ?? defaultCopilotHome();
  }

  setSourceRoot(sourceRoot: string): void {
    if (this.#sourceRoot !== undefined && this.#sourceRoot !== sourceRoot) {
      throw new Error("The automatic paste workspace changed during the session.");
    }
    this.#sourceRoot = sourceRoot;
  }

  // A live workspace from the prompt hook wins; the recorded one covers an extension restart.
  #sourceDirectory(): string | undefined {
    return this.#sourceRoot ?? this.#restoredSourceRoot;
  }

  #workspaceRoot(): string {
    const sourceRoot = this.#sourceDirectory();
    if (sourceRoot === undefined) {
      throw new Error("This session has no workspace folder to choose files from.");
    }
    return sourceRoot;
  }

  async #observe(operation: (telemetry: AutomaticPasteAuditRecorder) => Promise<void>): Promise<void> {
    const telemetry = await this.#telemetry;
    if (telemetry !== null) await operation(telemetry);
  }

  /**
   * Reloads the files this review already compared (index = record position) and appends any
   * file the prompt newly put in scope with "+". Unreadable or changed files are left out.
   */
  async #inScopeFiles(
    rawPrompt: string,
    recorded: readonly InScopeFileRecord[],
  ): Promise<{ records: InScopeFileRecord[]; files: Map<number, InScopeFile> }> {
    const sourceRoot = this.#sourceDirectory();
    const options = {
      copilotHome: this.#copilotHome,
      ...(sourceRoot === undefined ? {} : { sourceRoot }),
    };
    const records = [...recorded];
    const files = new Map<number, InScopeFile>();
    for (const [index, record] of records.entries()) {
      // A file picked in the review panel counts only in a rescore that still attaches it.
      if (record.origin === "canvas") continue;
      const file = await loadRecordedInScopeFile(record, options);
      if (file !== null) files.set(index, file);
    }
    const references = rawPrompt.length === 0 ? [] : findInScopeFileReferences(rawPrompt);
    for (const file of references.length === 0 ? [] : await loadInScopeFiles(references, options)) {
      const existing = records.findIndex((record) => record.path === file.path && record.hash === file.hash);
      if (existing !== -1) {
        files.set(existing, file);
        continue;
      }
      if (records.length >= INTAKE_LIMITS.maxSources) break;
      records.push(inScopeFileRecord(file));
      files.set(records.length - 1, file);
    }
    return { records, files };
  }

  async #prepareWithTelemetry(
    trigger: "initial" | "evidence-added" | "omission-restored" | "reprepared",
    operation: () => Promise<ValidatedReview>,
    addedSourceCount = 0,
  ): Promise<ValidatedReview> {
    await this.#observe((telemetry) => telemetry.preparationStarted(trigger));
    const started = performance.now();
    try {
      const review = await operation();
      await this.#observe((telemetry) => telemetry.preparationCompleted(review, performance.now() - started));
      if (trigger !== "initial") {
        await this.#observe((telemetry) => telemetry.evidenceUpdated(
          trigger === "evidence-added" ? "sources-added" : trigger,
          addedSourceCount,
        ));
      }
      return review;
    } catch (error) {
      await this.#observe((telemetry) => telemetry.preparationFailed(performance.now() - started, error));
      throw error;
    }
  }

  async #summarize(
    receipt: ReceiptSummary,
    preparation: ValidatedPreparation,
    lineCount: number,
    sourceCount: number,
  ): Promise<AutomaticPasteSummary> {
    // The existing pipeline and all seven CQ signals finish before this boundary.
    const summary = summaryFor(receipt, preparation, lineCount, sourceCount);
    if (this.#modelSelection === undefined) return summary;
    const modelSelection = await assessModelSelection({
      schemaVersion: 1,
      promptOrigin: "suggested",
      prompt: summary.suggestedPrompt,
      binding: {
        promptDigest: hashText(summary.suggestedPrompt),
        reviewGeneration: receipt.binding.generation,
        reviewRevision: receipt.binding.revision,
      },
      completedSignals: receipt.signals,
      gate: { decision: summary.decision, readiness: summary.readiness },
      inputTokens: countTokens(summary.suggestedPrompt, utf8EstimateTokenizer),
    }, this.#modelSelection);
    return SummarySchema.parse({ ...summary, modelSelection });
  }

  async #readOriginalPrompt(state: AutomaticPasteState): Promise<string> {
    try {
      const prompt = await readFile(this.#originalPromptPath, "utf8");
      if (prompt.length > 0) return prompt;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    const review = await loadReview(await this.#store(), state.anchor, state.binding);
    const prompt = originalPromptFor(review.preparation);
    await writeFile(this.#originalPromptPath, prompt, "utf8");
    return prompt;
  }

  async #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.#tail;
    let release!: () => void;
    this.#tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  async #load(force = false): Promise<void> {
    if (force) this.#loaded = false;
    if (this.#loaded) return;
    await mkdir(this.#root, { recursive: true });
    try {
      const stored: unknown = JSON.parse(await readFile(this.#statePath, "utf8"));
      const needsSuggestedPrompt = typeof stored === "object" && stored !== null
        && "stage" in stored && stored.stage === "awaiting-decision"
        && "summary" in stored && typeof stored.summary === "object" && stored.summary !== null
        && !("suggestedPrompt" in stored.summary);
      const needsWorkflow = typeof stored === "object" && stored !== null
        && "stage" in stored && stored.stage === "awaiting-decision"
        && "summary" in stored && typeof stored.summary === "object" && stored.summary !== null
        && !("workflow" in stored.summary);
      const needsPipeline = typeof stored === "object" && stored !== null
        && "schemaVersion" in stored && stored.schemaVersion === 2
        && "stage" in stored && stored.stage === "awaiting-decision"
        && "summary" in stored && typeof stored.summary === "object" && stored.summary !== null
        && !("pipeline" in stored.summary);
      this.#state = StateSchema.parse(stored);
      this.#restoredSourceRoot = this.#state.schemaVersion === 2 ? this.#state.sourceRoot : undefined;
      if (this.#state.summary.modelSelection !== undefined) assertRecordedProjection(this.#state);
      if (needsSuggestedPrompt || needsWorkflow || needsPipeline) {
        const review = await loadReview(await this.#store(), this.#state.anchor, this.#state.binding);
        const receipt = createReceiptSummary(review);
        await this.#save(viewFor({
          ...this.#state,
          binding: receipt.binding,
          summary: await this.#summarize(receipt, review.preparation, this.#state.lineCount, this.#state.sourceCount),
        }));
      }
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        this.#state = null;
      } else {
        throw error;
      }
    }
    this.#loaded = true;
  }

  async #save(state: AutomaticPasteState): Promise<void> {
    const parsed = StateSchema.parse(state);
    assertRecordedProjection(parsed);
    this.#state = parsed;
    await writeFile(this.#statePath, `${JSON.stringify(this.#state)}\n`, "utf8");
  }

  async #store(create = false) {
    await mkdir(this.#root, { recursive: true });
    if (this.#storeInstance !== undefined) return this.#storeInstance;
    this.#storeInstance = await FileSystemStore.open(this.#storePath, { create });
    return this.#storeInstance;
  }

  /**
   * True only for the exact prompt the user sent from the review panel, while that send is
   * active. Every other prompt, including one quoting the approved text, is reviewed again.
   */
  async admitsDispatchedPrompt(prompt: string): Promise<boolean> {
    return this.#exclusive(async () => {
      await this.#load();
      return this.#admit([prompt]);
    });
  }

  async #admit(prompts: readonly string[]): Promise<boolean> {
    const state = this.#state;
    if (state?.stage !== "active" || state.schemaVersion !== 2 || state.dispatch === undefined) return false;
    const { promptDigest } = state.dispatch;
    return prompts.some((prompt) => dispatchDigest(prompt) === promptDigest);
  }

  async handlePrompt(
    prompt: string,
    capture?: AutomaticPasteCapture | readonly CopilotPastedTextSource[],
    options: { readonly rawPrompt?: string } = {},
  ): Promise<AutomaticPastePromptResult> {
    return this.#exclusive(async () => {
      const started = performance.now();
      const stages: Record<string, number> = {};
      const mark = async <T>(name: string, operation: () => Promise<T>): Promise<T> => {
        const stageStarted = performance.now();
        try {
          return await operation();
        } finally {
          stages[name] = performance.now() - stageStarted;
        }
      };
      try {
        await this.#load();
        // Host context such as <tagged_files> names the files attached with "+".
        const rawPrompt = options.rawPrompt ?? prompt;
        if (await this.#admit([rawPrompt, prompt])) {
          return { kind: "pass" };
        }
        prompt = stripCopilotHostContext(prompt);
      const awaitingState = this.#state?.stage === "awaiting-decision" ? this.#state : null;
      if (awaitingState !== null) {
        const reminder = {
          kind: "reminder" as const,
          modifiedPrompt: reviewPrompt(awaitingState.summary, awaitingState.request),
          additionalContext: reviewContext(),
          summary: awaitingState.summary,
        };
        if (isAutomaticPaste(prompt)) {
          const store = await this.#store();
          const present = new Set((await loadReview(store, awaitingState.anchor, awaitingState.binding))
            .preparation.root.intake.sources.map(({ artifact }) => artifact.id));
          const pasted = withDistinctIds(capture === undefined
            ? [anonymousEvidence(`chat-paste-${awaitingState.sourceCount + 1}`, prompt)]
            : sourceCapture(prompt, capture).sources, present);
          const inScope = await this.#inScopeFiles(rawPrompt, recordedInScopeFiles(awaitingState));
          const captured = separateInScopeCopies(pasted, inScope.files, present);
          const [first, ...rest] = captured;
          if (first === undefined) return reminder;
          const review = await mark("add-evidence", () => this.#prepareWithTelemetry("evidence-added", async () => {
              let current = await addAutomaticEvidenceReview(
                store,
                awaitingState.anchor,
                awaitingState.binding,
                first,
                this.#sourceDirectory(),
                inScope.records,
              );
              for (const evidence of rest) {
                current = await addAutomaticEvidenceReview(
                  store,
                  awaitingState.anchor,
                  current.binding,
                  evidence,
                  this.#sourceDirectory(),
                  inScope.records,
                );
              }
              return current;
            }, captured.length));
          const receipt = createReceiptSummary(review);
          const addedLines = captured.reduce((total, evidence) => total + countLines(evidence.content), 0);
          const nextState = {
            ...awaitingState,
            anchor: receipt.binding.anchorCaseHandle,
            binding: receipt.binding,
            sourceCount: awaitingState.sourceCount + captured.length,
            lineCount: awaitingState.lineCount + addedLines,
            summary: await this.#summarize(
              receipt,
              review.preparation,
              awaitingState.lineCount + addedLines,
              awaitingState.sourceCount + captured.length,
            ),
            decisionAt: null,
            ...(awaitingState.schemaVersion === 2 && "pipeline" in receipt.binding
              ? { pipeline: pipelineStateFor(review) }
              : {}),
            ...(awaitingState.schemaVersion === 2 && inScope.records.length > 0
              ? { inScopeFiles: inScope.records }
              : {}),
          };
          const state = viewFor(nextState);
          await mark("save-state", () => this.#save(state));
          return {
            kind: "review",
            modifiedPrompt: reviewPrompt(state.summary, state.request),
            additionalContext: reviewContext(),
            summary: state.summary,
          };
        }
        return reminder;
      }
      // An active dispatch releases only its own prompt (admitted above); anything else is
      // handled as a new prompt, so a later paste is reviewed rather than passed through.
      if (!isAutomaticPaste(prompt)) {
        return { kind: "pass" };
      }
      const pasted = sourceCapture(prompt, capture);
      const request = pasted.request;
      const inScope = await this.#inScopeFiles(rawPrompt, []);
      const sources = separateInScopeCopies(pasted.sources, inScope.files);
      const store = await mark("open-store", () => this.#store(true));
      const intake = await mark("ingest", () => ingestCaptured(request, sources));
      const review = await mark("prepare-context", () =>
        this.#prepareWithTelemetry(
          "initial",
          () => prepareAutomaticPipelineReview(store, intake, this.#sourceDirectory(), inScope.records),
        ));
      const startedReview = await mark("start-review", async () => review);
      const receipt = createReceiptSummary(startedReview);
      const summary = await mark("model-selection-summary", () =>
        this.#summarize(receipt, startedReview.preparation, countLines(prompt), sources.length));
      const sourceRoot = this.#sourceDirectory();
      const state = viewFor({
        schemaVersion: 2,
        stage: "awaiting-decision",
        anchor: receipt.binding.anchorCaseHandle,
        binding: receipt.binding,
        request,
        sourceCount: sources.length,
        lineCount: countLines(prompt),
        summary,
        decisionAt: null,
        pipeline: pipelineStateFor(startedReview),
        ...(inScope.records.length > 0 ? { inScopeFiles: inScope.records } : {}),
        ...(sourceRoot === undefined ? {} : { sourceRoot }),
      });
      await writeFile(this.#originalPromptPath, prompt, "utf8");
      await mark("save-state", () => this.#save(state));
      return {
        kind: "review",
        modifiedPrompt: reviewPrompt(summary, request),
        additionalContext: reviewContext(),
        summary,
      };
      } finally {
        this.#onTiming({ operation: "handle-prompt", totalMs: performance.now() - started, stages });
      }
    });
  }

  async current(): Promise<AutomaticPasteState | null> {
    return this.#exclusive(async () => {
      await this.#load();
      return this.#state === null ? null : viewFor(this.#state);
    });
  }

  /** Canvas-only adapter input: all seven checks and the exact selected draft. */
  async modelSelectionRequest(expected: unknown): Promise<ModelSelectionRequest> {
    const request = AutomaticPasteContinueRequestSchema.parse(expected);
    return this.#exclusive(async () => {
      const accepted = await this.#validateContinuation(request, "awaiting-decision");
      const prompt = stripCopilotHostContext(request.prompt ?? accepted.prompt);
      if (prompt.length === 0) throw new Error("Model selection needs a nonempty prompt.");
      return {
        schemaVersion: 1, promptOrigin: prompt === accepted.prompt ? "suggested" : "edited", prompt,
        binding: { promptDigest: hashText(prompt), reviewGeneration: accepted.state.binding.generation,
          reviewRevision: accepted.state.binding.revision },
        completedSignals: { method: "developer-signals-v1", signals: accepted.state.summary.signals },
        gate: { decision: accepted.state.summary.decision, readiness: accepted.state.summary.readiness },
        inputTokens: countTokens(prompt, utf8EstimateTokenizer),
      };
    });
  }

  async recordModelSelectionAssessment(view: ModelReviewView): Promise<void> {
    await this.#exclusive(async () => {
      await this.#load();
      await this.#observe((telemetry) => telemetry.modelSelectionAssessed(view));
    });
  }

  async recordModelSelectionDecision(view: ModelReviewView, choice: "accept" | "reject"): Promise<void> {
    await this.#exclusive(async () => {
      await this.#load();
      await this.#observe((telemetry) => telemetry.modelSelectionDecided(view, choice));
    });
  }

  async addEvidence(content: string, filename = "pasted-text", sourceId?: string): Promise<AutomaticPasteState> {
    return this.#exclusive(async () => {
      await this.#load();
      if (this.#state?.stage !== "awaiting-decision") {
        throw new Error("No automatic paste review is awaiting evidence.");
      }
      const state = this.#state;
      const nextSource = state.sourceCount + 1;
      const store = await this.#store();
      const added = AddedEvidenceSchema.parse({
        id: sourceId ?? `chat-paste-${nextSource}`,
        name: filename,
        content,
      });
      const inScope = await this.#inScopeFiles("", recordedInScopeFiles(state));
      const present = new Set((await loadReview(store, state.anchor, state.binding))
        .preparation.root.intake.sources.map(({ artifact }) => artifact.id));
      const evidence = separateInScopeCopies(
        sourceId === undefined ? withDistinctIds([added], present) : [added],
        inScope.files,
        present,
      );
      const [first, ...rest] = evidence;
      if (first === undefined) return viewFor(state);
      const review = await this.#prepareWithTelemetry(
        "evidence-added",
        async () => {
          let current = await addAutomaticEvidenceReview(
            store,
            state.anchor,
            state.binding,
            first,
            this.#sourceDirectory(),
            inScope.records,
          );
          for (const next of rest) {
            current = await addAutomaticEvidenceReview(
              store,
              state.anchor,
              current.binding,
              next,
              this.#sourceDirectory(),
              inScope.records,
            );
          }
          return current;
        },
        evidence.length,
      );
      const receipt = createReceiptSummary(review);
      const lineCount = state.lineCount + countLines(content);
      const sourceCount = state.sourceCount + evidence.length;
      const updated = viewFor({
        ...state,
        anchor: receipt.binding.anchorCaseHandle,
        binding: receipt.binding,
        sourceCount,
        lineCount,
        summary: await this.#summarize(receipt, review.preparation, lineCount, sourceCount),
        decisionAt: null,
        ...(state.schemaVersion === 2 && "pipeline" in receipt.binding
          ? { pipeline: pipelineStateFor(review) }
          : {}),
      });
      await this.#save(updated);
      return updated;
    });
  }

  async rescoreEditedPrompt(prompt: string, attachments: readonly string[] = []): Promise<AutomaticPasteState> {
    const locators = WorkspaceLocatorsSchema.parse(attachments);
    return this.#exclusive(async () => {
      await this.#load();
      prompt = stripCopilotHostContext(prompt);
      if (this.#state?.stage !== "awaiting-decision") {
        throw new Error("No automatic paste review is awaiting a rescore.");
      }
      if (prompt.trim().length === 0) {
        throw new Error("Edit the reduced prompt before rescoring.");
      }
      const state = this.#state;
      await this.#readOriginalPrompt(state);
      const store = await this.#store();
      const inScope = await this.#inScopeFiles("", recordedInScopeFiles(state));
      const panel = await this.#attachPanelFiles(inScope, locators);
      const attached = panel.indices;
      let edited = editedEvidenceFor(prompt, state.request);
      // A reference note kept from the displayed prompt still stands for its in-scope file.
      const restored: number[] = [];
      for (const [index, file] of inScope.files) {
        const note = inScopeReferenceNote(file);
        if (!edited.includes(note)) continue;
        edited = edited.split(note).join("");
        restored.push(index);
      }
      const separated = separateInScopeCopies(
        edited.trim().length === 0 ? [] : [anonymousEvidence("edited-prompt-1", edited)],
        inScope.files,
      );
      const references = new Map(separated
        .filter(({ id }) => IN_SCOPE_SOURCE_ID.test(id))
        .map((source) => [source.id, source] as const));
      // A panel file whose pasted copy was just found is referenced exactly like a "+" file.
      for (const [index, record] of inScope.records.entries()) {
        if (record.origin !== "canvas") continue;
        const { pastedCopy: _previous, ...rest } = record;
        inScope.records[index] = references.has(inScopeSourceId(index)) || restored.includes(index)
          ? { ...rest, pastedCopy: true } : rest;
      }
      for (const index of [...restored, ...attached]) {
        const file = inScope.files.get(index);
        const id = inScopeSourceId(index);
        if (file === undefined || references.has(id)) continue;
        references.set(id, AddedEvidenceSchema.parse({ id, name: file.displayName, content: file.content }));
      }
      const sources = [
        ...separated.filter(({ id }) => !IN_SCOPE_SOURCE_ID.test(id)),
        ...panel.reduced,
        ...[...references.values()].sort((left, right) =>
          left.id.localeCompare(right.id, undefined, { numeric: true })),
      ];
      if (sources.length === 0) {
        throw new Error("Edit the reduced prompt before rescoring.");
      }
      const intake = await ingestCaptured(state.request, sources);
      // A rescore rebuilds the source set from the edited prompt and the panel's attachments,
      // so the sources this revision genuinely gained are the ones it carries beyond the last.
      const review = await this.#prepareWithTelemetry(
        "reprepared",
        () => prepareAutomaticPipelineReview(store, intake, this.#sourceDirectory(), inScope.records),
        Math.max(0, sources.length - state.sourceCount),
      );
      const receipt = createReceiptSummary(review);
      const lineCount = countLines(prompt);
      const rescoredSummary = await this.#summarize(receipt, review.preparation, lineCount, sources.length);
      const originalTokens = state.summary.originalTokens;
      const savedTokens = Math.max(0, originalTokens - rescoredSummary.preparedTokens);
      const updated = viewFor({
        ...withCanvasAttachments(state, panel.attachments),
        anchor: receipt.binding.anchorCaseHandle,
        binding: receipt.binding,
        sourceCount: sources.length,
        lineCount,
        summary: SummarySchema.parse({
          ...rescoredSummary,
          originalTokens,
          savedTokens,
          savedPercent: originalTokens === 0 ? 0 : Math.round(savedTokens / originalTokens * 100),
        }),
        decisionAt: null,
        ...(state.schemaVersion === 2 && "pipeline" in receipt.binding
          ? { pipeline: pipelineStateFor(review) }
          : {}),
        ...(state.schemaVersion === 2 && inScope.records.length > 0
          ? { inScopeFiles: inScope.records }
          : {}),
      });
      await this.#save(updated);
      return updated;
    });
  }

  async #panelFile(locator: string): Promise<PanelFile> {
    const upload = UPLOAD_LOCATOR.exec(locator);
    if (upload !== null) {
      return loadPanelFile(this.#uploadsPath, locator.slice("upload:".length), "attachment", upload[2]);
    }
    return loadPanelFile(this.#workspaceRoot(), locator, "workspace");
  }

  async #attachPanelFiles(
    inScope: { records: InScopeFileRecord[]; files: Map<number, InScopeFile> },
    locators: readonly string[],
  ): Promise<{ indices: number[]; reduced: AddedEvidence[]; attachments: CanvasAttachment[] }> {
    const indices: number[] = [];
    const reduced: AddedEvidence[] = [];
    const attachments: CanvasAttachment[] = [];
    const seen = new Set<string>();
    for (const locator of locators) {
      const selected = await this.#panelFile(locator);
      if (selected.mode === "reduce") {
        if (seen.has(selected.path)) continue;
        seen.add(selected.path);
        const sourceId = `attached-file-${reduced.length + 1}`;
        reduced.push(AddedEvidenceSchema.parse({ id: sourceId, name: selected.displayName, content: selected.content }));
        attachments.push({
          path: selected.displayName, lines: selected.lines, locator, mode: "reduce", hash: selected.hash, sourceId,
        });
        continue;
      }
      const { file } = selected;
      if (seen.has(file.path)) continue;
      seen.add(file.path);
      let index = inScope.records.findIndex((record) => record.path === file.path && record.hash === file.hash);
      if (index === -1) {
        if (inScope.records.length >= INTAKE_LIMITS.maxSources) {
          throw new Error("This review already tracks the maximum number of files.");
        }
        inScope.records.push({ ...inScopeFileRecord(file), origin: "canvas" });
        index = inScope.records.length - 1;
      }
      inScope.files.set(index, file);
      indices.push(index);
      attachments.push({ path: file.displayName, lines: file.lastLine, locator, mode: "attach", hash: file.hash });
    }
    return { indices, reduced, attachments };
  }

  /** Workspace files for the review panel's picker; nothing is read or attached yet. */
  async listWorkspaceFiles(query = ""): Promise<WorkspaceFileListing> {
    const root = await this.#exclusive(async () => {
      await this.#load();
      return this.#workspaceRoot();
    });
    return listWorkspaceFiles(root, query.slice(0, 256));
  }

  /** Describes picked files as attachment chips; they count after the next rescore. */
  async describeAttachments(locators: readonly string[]): Promise<PanelAttachmentChip[]> {
    const paths = WorkspaceLocatorsSchema.min(1).parse(locators);
    return this.#exclusive(async () => {
      await this.#load();
      if (this.#state?.stage !== "awaiting-decision") {
        throw new Error("No automatic paste review is awaiting evidence.");
      }
      const chips: PanelAttachmentChip[] = [];
      for (const locator of paths) chips.push(chipFor(locator, await this.#panelFile(locator)));
      return chips;
    });
  }

  /**
   * Copies a file uploaded in the panel into the session folder, as Copilot's "+" does, so it
   * can be attached by path like a workspace file.
   */
  async storeUpload(name: string, content: string): Promise<PanelAttachmentChip> {
    if (typeof content !== "string" || content.length === 0) throw new Error("The uploaded file is empty.");
    if (Buffer.byteLength(content, "utf8") > MAX_UPLOAD_BYTES) {
      throw new Error("Uploaded files are limited to 1 MiB each.");
    }
    return this.#exclusive(async () => {
      await this.#load();
      if (this.#state?.stage !== "awaiting-decision") {
        throw new Error("No automatic paste review is awaiting evidence.");
      }
      const fileName = `${randomUUID()}-${uploadFileName(name)}`;
      await mkdir(this.#uploadsPath, { recursive: true });
      await writeFile(join(this.#uploadsPath, fileName), content, { encoding: "utf8", flag: "wx" });
      const locator = `upload:${fileName}`;
      return chipFor(locator, await this.#panelFile(locator));
    });
  }

  /**
   * The files sent with a panel decision. They must be the files the latest rescore scored;
   * each is re-read so a file edited since then is not sent under a stale score.
   */
  async #resolveAttachments(
    state: AutomaticPasteState,
    locators: readonly string[],
    review: ValidatedReview,
    original: boolean,
  ): Promise<AutomaticPasteAttachment[]> {
    const recorded = state.schemaVersion === 2 ? state.canvasAttachments ?? [] : [];
    const scored = recorded.map((entry) => entry.locator ?? entry.path);
    if (!sameLocators(locators, scored)) {
      throw new Error("The attached files changed since the last rescore. Rescore before continuing.");
    }
    const attachments: AutomaticPasteAttachment[] = [];
    for (const entry of recorded) {
      const selected = await this.#panelFile(entry.locator ?? entry.path);
      const current = selected.mode === "attach" ? selected.file.hash : selected.hash;
      if (entry.hash !== undefined && entry.hash !== current) {
        throw new Error(`${entry.path} changed since the last rescore. Rescore before continuing.`);
      }
      if (selected.mode === "attach" || original) {
        const path = selected.mode === "attach" ? selected.file.path : selected.path;
        attachments.push({ type: "file", path, displayName: entry.path });
        continue;
      }
      const artifact = review.preparation.root.intake.sources
        .map((source) => source.artifact)
        .find((candidate) => candidate.id === entry.sourceId);
      if (artifact === undefined) {
        throw new Error(`${entry.path} is not part of the current review. Rescore before continuing.`);
      }
      const directory = join(this.#root, "outgoing", artifact.hash.slice("sha256:".length, "sha256:".length + 16));
      const path = join(directory, uploadFileName(entry.path.split("/").at(-1) ?? entry.path));
      await mkdir(directory, { recursive: true });
      await writeFile(path, `${reducedSourceText(artifact, review.preparation.document)}\n`, "utf8");
      attachments.push({ type: "file", path, displayName: `${entry.path} (reduced)` });
    }
    return attachments;
  }

  /** Records pasted-text attachments whose content must reach the model only through review. */
  async withholdAttachments(names: readonly string[]): Promise<void> {
    const valid = names.map((name) => name.toLowerCase()).filter((name) => PASTED_TEXT_FILE.test(name));
    if (valid.length === 0) return;
    await this.#exclusive(async () => {
      const merged = [...new Set([...await this.#readWithheld(), ...valid])].slice(-MAX_WITHHELD_ATTACHMENTS);
      await mkdir(this.#root, { recursive: true });
      await writeFile(this.#withheldPath, `${JSON.stringify({ schemaVersion: 1, names: merged })}\n`, "utf8");
    });
  }

  async withheldAttachments(): Promise<string[]> {
    return this.#exclusive(() => this.#readWithheld());
  }

  async #readWithheld(): Promise<string[]> {
    try {
      return WithheldAttachmentsSchema.parse(JSON.parse(await readFile(this.#withheldPath, "utf8"))).names;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw error;
    }
  }

  async #validateContinuation(
    expected: AutomaticPasteContinueRequest,
    stage: "awaiting-decision" | "active",
  ): Promise<{ prompt: string; state: AutomaticPasteState; review: ValidatedReview }> {
    await this.#load(true);
    const state = this.#state;
    if (state?.stage !== stage) {
      throw new Error(stage === "awaiting-decision"
        ? "No automatic paste review is awaiting a Go ahead decision."
        : "The automatic paste dispatch is no longer active.");
    }
    if (state.schemaVersion !== 2 || state.pipeline === null) {
      throw new Error("This automatic paste review has no exact displayed projection binding. Refresh the review before continuing.");
    }
    if (!isDeepStrictEqual(expected.binding, state.binding)) {
      throw new Error("The automatic paste review changed after this panel was rendered; refresh the review before continuing.");
    }
    if (expected.projectionDigest !== state.pipeline.projectionDigest) {
      throw new Error("The displayed automatic paste projection is stale; refresh the review before continuing.");
    }
    assertRecordedProjection(state);
    const review = await loadReview(await this.#store(), state.anchor, state.binding);
    if (!isDeepStrictEqual(review.binding, state.binding)
      || !("pipeline" in review.binding)
      || review.binding.pipeline.projection.digest !== state.pipeline.projectionDigest) {
      throw new Error("The automatic paste review changed before dispatch; refresh the review before continuing.");
    }
    return { state, prompt: state.summary.suggestedPrompt, review };
  }

  async #dispatchContinuation(
    request: AutomaticPasteContinueRequest,
    selectPrompt: (accepted: { state: AutomaticPasteState; prompt: string }) => Promise<string> | string,
    choice: "accepted" | "rejected",
    recordSubmission: boolean,
    onContinue?: AutomaticPasteDispatch,
  ): Promise<{ prompt: string; state: AutomaticPasteState }> {
    return this.#exclusive(async () => {
      const accepted = await this.#validateContinuation(request, "awaiting-decision");
      const prompt = await selectPrompt(accepted);
      if (prompt.trim().length === 0) {
        throw new Error("The selected prompt is empty; refresh the review before continuing.");
      }
      const current = accepted.state;
      if (current.schemaVersion !== 2) {
        throw new Error("This automatic paste review has no exact displayed projection binding. Refresh the review before continuing.");
      }
      const attachments = await this.#resolveAttachments(
        current,
        request.attachments ?? [],
        accepted.review,
        choice === "rejected",
      );
      const matchesAssessment = hashText(prompt) === request.projectionDigest;
      // This first stage assesses the suggested projection only. Never carry its
      // advice into a different edited/original dispatch as though it were current.
      const { modelSelection: _advice, ...withoutAdvice } = current.summary;
      const state = viewFor({
        ...current,
        summary: prompt === current.summary.suggestedPrompt ? current.summary : withoutAdvice,
        stage: "active",
        decisionAt: new Date().toISOString(),
        dispatch: { promptDigest: dispatchDigest(prompt) },
      });
      await this.#save(state);
      if (recordSubmission && !matchesAssessment) {
        await this.#observe((telemetry) => telemetry.invalidate("validation-failed"));
      } else {
        await this.#observe((telemetry) => telemetry.decided(choice, accepted.review));
      }
      if (onContinue !== undefined) {
        await this.#validateContinuation(request, "active");
        const submittedAt = performance.now();
        const recordingSubmission = recordSubmission && matchesAssessment;
        if (recordingSubmission) {
          await this.#observe((telemetry) => telemetry.submissionStarted(accepted.review, prompt));
        }
        try {
          await onContinue(prompt, attachments);
          if (recordingSubmission) {
            await this.#observe((telemetry) => telemetry.submissionFinished("submitted", performance.now() - submittedAt));
          }
        } catch (error) {
          if (recordingSubmission) {
            const elapsedMs = performance.now() - submittedAt;
            await this.#observe((telemetry) => telemetry.submissionFinished("not-submitted", elapsedMs, error));
          }
          throw error;
        }
      }
      return { state, prompt };
    });
  }

  async continueWithPreparedContext(
    expected: unknown,
    onContinue?: AutomaticPasteDispatch,
  ): Promise<{ prompt: string; state: AutomaticPasteState }> {
    const request = AutomaticPasteContinueRequestSchema.parse(expected);
    return this.#dispatchContinuation(
      request,
      (accepted) => stripCopilotHostContext(request.prompt ?? accepted.prompt),
      "accepted",
      true,
      onContinue,
    );
  }

  async continueWithOriginalPrompt(
    expected: unknown,
    onContinue?: AutomaticPasteDispatch,
  ): Promise<{ prompt: string; state: AutomaticPasteState }> {
    const request = AutomaticPasteContinueRequestSchema.parse(expected);
    return this.#dispatchContinuation(
      request,
      (accepted) => this.#readOriginalPrompt(accepted.state),
      "rejected",
      false,
      onContinue,
    );
  }

  async cancel(): Promise<AutomaticPasteState> {
    return this.#exclusive(async () => {
      await this.#load();
      if (this.#state === null || this.#state.stage === "completed" || this.#state.stage === "cancelled") {
        throw new Error("No automatic paste review is awaiting a decision.");
      }
      const state = viewFor({
        ...withoutDispatch(this.#state),
        stage: "cancelled",
        decisionAt: new Date().toISOString(),
      });
      await this.#save(state);
      const review = await loadReview(await this.#store(), state.anchor, state.binding);
      await this.#observe((telemetry) => telemetry.decided("cancelled", review));
      return state;
    });
  }

  async completeActiveTurn(): Promise<boolean> {
    return this.#exclusive(async () => {
      await this.#load();
      const state = this.#state;
      if (state?.stage !== "active") return false;
      await this.#save(viewFor({
        ...withoutDispatch(state),
        stage: "completed",
      }));
      return true;
    });
  }

  async retryAfterSendFailure(request?: { readonly outcome: "not-sent" }): Promise<void> {
    await this.#exclusive(async () => {
      await this.#load();
      if (this.#state?.stage !== "active") return;
      if (request?.outcome !== "not-sent") return;
      await this.#observe((telemetry) => telemetry.submissionFinished("not-submitted", null));
      await this.#observe((telemetry) => telemetry.reoffer());
      await this.#save(viewFor({
        ...withoutDispatch(this.#state),
        stage: "awaiting-decision",
        decisionAt: null,
      }));
    });
  }

  async writeGate(): Promise<WriteGateEnforcement | null> {
    return this.#exclusive(async () => {
      await this.#load();
      if (this.#state === null || this.#state.stage === "completed" || this.#state.stage === "cancelled") {
        return null;
      }
      const summary = this.#state.summary;
      const coverage = gatedEvidenceCoverage(this.#state);
      if (this.#state.stage !== "active") {
        await this.#observe((telemetry) =>
          telemetry.gate("deny", summary.verdict, summary.readiness, true, coverage));
        return {
          decision: "deny",
          message: `Context Overflow is waiting for the user's decision in its review panel. Stop here and end your turn: do not use tools, open Context Overflow canvases or tools, or read session files. The user will send the reviewed prompt when ready.`,
        };
      }
      const enforcement = enforceActiveAutomaticWriteGate(summary);
      await this.#observe((telemetry) =>
        telemetry.gate(enforcement.decision, summary.verdict, summary.readiness, false, coverage));
      return enforcement;
    });
  }

  async recordPresented(expected: unknown): Promise<void> {
    await this.#exclusive(async () => {
      const request = AutomaticPasteContinueRequestSchema.parse(expected);
      const current = await this.#validateContinuation(request, "awaiting-decision");
      await this.#observe((telemetry) => telemetry.presented(current.review));
    });
  }

  async closeTelemetry(endSession = false): Promise<void> {
    await this.#observe((telemetry) => telemetry.close(endSession));
  }
}

export function createAutomaticPasteWorkflow(root: string, options?: AutomaticPasteWorkflowOptions): AutomaticPasteWorkflow {
  return new AutomaticPasteWorkflow(root, options);
}
