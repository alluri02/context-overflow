import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
  sliceSource,
  sourceLines,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import { ingest } from "@context-overflow/intake";
import { prepareContext } from "@context-overflow/reducer";
import type { ValidatedPreparation } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import {
  AddedEvidenceSchema,
  ReviewBindingSchema,
  addEvidenceReview,
  createReceiptSummary,
  loadReview,
  startReview,
} from "@context-overflow/review";
import type { DeveloperSignal } from "@context-overflow/core";
import type { ReceiptSummary } from "@context-overflow/review";
import type { AddedEvidence } from "@context-overflow/review";
import type { CopilotPastedTextSource, ExpandedCopilotPastedTextPrompt } from "./paste-attachment.js";
import type { WriteGateEnforcement } from "./write-gate.js";

export const AUTOMATIC_PASTE_MIN_LINES = 40;
export const AUTOMATIC_PASTE_MIN_TOKENS = 1_000;
export const AUTOMATIC_PASTE_PROMPT_PREFIX = "[CONTEXT OVERFLOW - APPROVED PREPARED CONTEXT]";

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

const SummarySchema = z.strictObject({
  lineCount: z.number().int().positive(),
  sourceCount: z.number().int().positive(),
  percent: z.number().int().min(0).max(100),
  verdict: z.enum(["insufficient", "partial", "sufficient"]),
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
  pipeline: z.strictObject({
    assessmentDigest: HashSchema,
    assessmentVersion: z.literal(1),
    projectionDigest: HashSchema,
    projectionVersion: z.literal(1),
    projectionKind: z.enum(["automatic-conversation", "configured-handoff", "manual"]),
    taskHash: HashSchema.nullable(),
    classification: z.enum(["unit-test-failure", "ci-failure", "runtime-failure"]).nullable(),
    policyVersion: z.string().min(1).max(128),
    reviewGeneration: z.uuid(),
    reviewRevision: z.number().int().positive(),
  }).nullable(),
});

const StateSchema = z.union([LegacyAutomaticPasteStateSchema, PipelineAutomaticPasteStateSchema]);

export type AutomaticPasteSummary = z.infer<typeof SummarySchema>;
export type AutomaticPasteState = z.infer<typeof StateSchema>;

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
}

function defaultTimingSink(timing: AutomaticPasteTiming): void {
  if (process.env.CONTEXT_OVERFLOW_TIMING !== "1") return;
  process.stderr.write(`[context-overflow timing] ${JSON.stringify(timing)}\n`);
}

function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split(/\r\n|\n|\r/).length;
}

function selectActedSignal(receipt: ReceiptSummary): DeveloperSignal | null {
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
  if (receipt.gate.decision === "gather-more-evidence") return actionable("CQ-06") ?? actionable("CQ-03");
  for (const id of ["CQ-01", "CQ-02", "CQ-07"] as const) {
    const candidate = actionable(id);
    if (candidate !== null) return candidate;
  }
  return null;
}

function omissionNote(preparation: ValidatedPreparation, transformationId: string): string {
  const transformation = preparation.document.context.transformations.find((record) => record.id === transformationId);
  if (transformation?.operation === "collapse-repetition") {
    return `\n[${transformation.occurrenceCount - 1} additional exact repeated copies omitted.]\n`;
  }
  if (transformation?.operation === "fold-success") return "\n[Successful boilerplate omitted.]\n";
  if (transformation?.operation === "reduce-boilerplate") return "\n[Formatting boilerplate omitted.]\n";
  if (transformation?.operation === "scope-omission") return "\n[Content outside the selected scope omitted.]\n";
  return "\n[Reversible content omission.]\n";
}

function suggestedPromptFor(preparation: ValidatedPreparation, receipt: ReceiptSummary): string {
  const sections = preparation.root.intake.sources.map(({ artifact }) => {
    const content = preparation.document.mappings
      .filter((mapping) => mapping.source.artifactId === artifact.id)
      .map((mapping) => mapping.kind === "retained"
        ? sliceSource(artifact.content, mapping.source.range)
        : omissionNote(preparation, mapping.transformationId))
      .join("")
      .trim();
    return preparation.root.intake.sources.length === 1
      ? content
      : `${artifact.name}:\n${content}`;
  });
  const uncertainty = receipt.gate.sufficiency.verdict === "sufficient"
    ? []
    : ["", `Evidence status: ${receipt.gate.sufficiency.verdict} (${receipt.gate.sufficiency.percent}%). Do not infer facts absent from the supplied evidence.`];
  return [
    preparation.root.intake.request ?? DEFAULT_REQUEST,
    "",
    "Evidence:",
    sections.join("\n\n"),
    ...uncertainty,
  ].join("\n").trim();
}

export function isAutomaticPaste(prompt: string): boolean {
  if (prompt.startsWith(AUTOMATIC_PASTE_PROMPT_PREFIX)) return false;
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

function summaryFor(receipt: ReceiptSummary, preparation: ValidatedPreparation, lineCount: number, sourceCount: number): AutomaticPasteSummary {
  const suggestedPrompt = suggestedPromptFor(preparation, receipt);
  const originalPrompt = [
    preparation.root.intake.request ?? DEFAULT_REQUEST,
    ...preparation.root.intake.sources.map(({ artifact }) => artifact.content),
  ].join("\n\n");
  const originalTokens = countTokens(originalPrompt, utf8EstimateTokenizer).count;
  const preparedTokens = countTokens(suggestedPrompt, utf8EstimateTokenizer).count;
  const savedTokens = Math.max(0, originalTokens - preparedTokens);
  const savedPercent = originalTokens === 0 ? 0 : Math.round(savedTokens / originalTokens * 100);
  const suggestions = [
    ...receipt.gate.sufficiency.requirements.flatMap((requirement) =>
      requirement.status === "present" || requirement.nextAction === null ? [] : [requirement.nextAction]),
    ...receipt.gate.sufficiency.namedButAbsent.map((entry) => `Add the exact source named ${entry.reference}.`),
  ].filter((suggestion, index, all) => all.indexOf(suggestion) === index).slice(0, 4);
  return SummarySchema.parse({
    lineCount,
    sourceCount,
    percent: receipt.gate.sufficiency.percent,
    verdict: receipt.gate.sufficiency.verdict,
    decision: receipt.gate.decision,
    readiness: receipt.readiness.status,
    statement: receipt.gate.sufficiency.statement,
    originalTokens,
    preparedTokens,
    savedTokens,
    savedPercent,
    missing: receipt.gate.sufficiency.requirements
      .filter((requirement) => requirement.status !== "present")
      .map((requirement) =>
        `${requirement.label}: ${requirement.finding}${requirement.nextAction === null ? "" : ` Next: ${requirement.nextAction}`}`),
    namedButAbsent: receipt.gate.sufficiency.namedButAbsent.map((entry) => entry.reference),
    signals: receipt.signals.signals,
    selectedSignal: selectActedSignal(receipt),
    suggestedPrompt,
    suggestions: suggestions.length > 0 ? suggestions : [
      "Review the prepared context and provenance, then continue only if it matches the task you intended.",
    ],
    tokenizer: `${receipt.tokenChange.after.tokenizer.name} v${receipt.tokenChange.after.tokenizer.version}`,
    tokenMethod: receipt.tokenChange.after.tokenizer.method,
    workflow: receipt.workflow,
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
    `Evidence sufficiency: ${summary.percent}% (${summary.verdict}).`,
    summary.statement,
    `Verdict: ${summary.verdict}; gate decision: ${summary.decision}; readiness: ${summary.readiness}.`,
    `Estimated context: ${summary.originalTokens} -> ${summary.preparedTokens} tokens; reduced by ${summary.savedTokens} (${summary.savedPercent}%).`,
    `Estimator: ${summary.tokenizer}; method: ${summary.tokenMethod}. These are context estimates, not actual model usage.`,
    "Evidence gaps:",
    ...gaps,
    ...named,
    "A Context Overflow review panel is open. Do not diagnose the original task or perform durable actions yet.",
    "Ask exactly one question: choose Update evidence or Go ahead with this evidence in that panel.",
  ].join("\n");
}

function reviewContext(): string {
  return [
    "Context Overflow intercepted the large paste before it entered model context.",
    "The visible user message contains only the bounded receipt summary.",
    "Do not infer a root cause from missing evidence and do not perform durable actions before the user chooses Go ahead with this evidence in the review panel.",
    "Report the sufficiency score and original-to-prepared token estimate, ask only whether to Update evidence or Go ahead with this evidence, then wait.",
  ].join(" ");
}

function viewFor(state: AutomaticPasteState): AutomaticPasteState {
  return StateSchema.parse(state);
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
            origin: "authorized-attachment",
            fileName: captured.name,
          },
        },
      };
    }),
  });
}

export class AutomaticPasteWorkflow {
  readonly #root: string;
  readonly #storePath: string;
  readonly #statePath: string;
  #loaded = false;
  #state: AutomaticPasteState | null = null;
  #tail: Promise<void> = Promise.resolve();
  #storeInstance: FileSystemStore | undefined;
  readonly #onTiming: (timing: AutomaticPasteTiming) => void;

  constructor(root: string, options: AutomaticPasteWorkflowOptions = {}) {
    this.#root = root;
    this.#storePath = join(root, "store");
    this.#statePath = join(root, "state.json");
    this.#onTiming = options.onTiming ?? defaultTimingSink;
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

  async #load(): Promise<void> {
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
      this.#state = StateSchema.parse(stored);
      if (needsSuggestedPrompt || needsWorkflow) {
        const review = await loadReview(await this.#store(), this.#state.anchor, this.#state.binding);
        const receipt = createReceiptSummary(review);
        await this.#save(viewFor({
          ...this.#state,
          binding: receipt.binding,
          summary: summaryFor(receipt, review.preparation, this.#state.lineCount, this.#state.sourceCount),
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
    this.#state = StateSchema.parse(state);
    await writeFile(this.#statePath, `${JSON.stringify(this.#state)}\n`, "utf8");
  }

  async #store(create = false) {
    await mkdir(this.#root, { recursive: true });
    if (this.#storeInstance !== undefined) return this.#storeInstance;
    this.#storeInstance = await FileSystemStore.open(this.#storePath, { create });
    return this.#storeInstance;
  }

  async handlePrompt(
    prompt: string,
    capture?: AutomaticPasteCapture | readonly CopilotPastedTextSource[],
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
        if (prompt.startsWith(AUTOMATIC_PASTE_PROMPT_PREFIX)) {
          return { kind: "pass" };
        }
      const awaitingState = this.#state?.stage === "awaiting-decision" ? this.#state : null;
      if (awaitingState !== null) {
        if (isAutomaticPaste(prompt)) {
          const captured = capture === undefined
            ? [anonymousEvidence(`chat-paste-${awaitingState.sourceCount + 1}`, prompt)]
            : sourceCapture(prompt, capture).sources;
          const review = await mark("add-evidence", async () => {
            const store = await this.#store();
            let current = await addEvidenceReview(
              store,
              awaitingState.anchor,
              awaitingState.binding,
              captured[0] as AddedEvidence,
            );
            for (const evidence of captured.slice(1)) {
              current = await addEvidenceReview(store, awaitingState.anchor, current.binding, evidence);
            }
            return current;
          });
          const receipt = createReceiptSummary(review);
          const addedLines = captured.reduce((total, evidence) => total + countLines(evidence.content), 0);
          const state = viewFor({
            ...awaitingState,
            binding: receipt.binding,
            sourceCount: awaitingState.sourceCount + captured.length,
            lineCount: awaitingState.lineCount + addedLines,
            summary: summaryFor(
              receipt,
              review.preparation,
              awaitingState.lineCount + addedLines,
              awaitingState.sourceCount + captured.length,
            ),
            decisionAt: null,
          });
          await mark("save-state", () => this.#save(state));
          return {
            kind: "review",
            modifiedPrompt: reviewPrompt(state.summary, state.request),
            additionalContext: reviewContext(),
            summary: state.summary,
          };
        }
        return {
          kind: "reminder",
          modifiedPrompt: reviewPrompt(awaitingState.summary, awaitingState.request),
          additionalContext: reviewContext(),
          summary: awaitingState.summary,
        };
      }
      if (this.#state?.stage === "active") {
        return { kind: "pass" };
      }
      if (!isAutomaticPaste(prompt)) {
        return { kind: "pass" };
      }
      const captured = sourceCapture(prompt, capture);
      const request = captured.request;
      const store = await mark("open-store", () => this.#store(true));
      const intake = await mark("ingest", () => ingestCaptured(request, captured.sources));
      const prepared = await mark("prepare-context", () => prepareContext(intake, store));
      const review = await mark("start-review", () => startReview(store, prepared.caseHandle));
      const receipt = createReceiptSummary(review);
      const summary = summaryFor(receipt, review.preparation, countLines(prompt), captured.sources.length);
      const state = viewFor({
        schemaVersion: 1,
        stage: "awaiting-decision",
        anchor: receipt.binding.anchorCaseHandle,
        binding: receipt.binding,
        request,
        sourceCount: captured.sources.length,
        lineCount: countLines(prompt),
        summary,
        decisionAt: null,
      });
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

  async addEvidence(content: string, filename = "pasted-text", sourceId?: string): Promise<AutomaticPasteState> {
    return this.#exclusive(async () => {
      await this.#load();
      if (this.#state?.stage !== "awaiting-decision") {
        throw new Error("No automatic paste review is awaiting evidence.");
      }
      const nextSource = this.#state.sourceCount + 1;
      const review = await addEvidenceReview(
        await this.#store(),
        this.#state.anchor,
        this.#state.binding,
        { id: sourceId ?? `chat-paste-${nextSource}`, name: filename, content },
      );
      const receipt = createReceiptSummary(review);
      const lineCount = this.#state.lineCount + countLines(content);
      const state = viewFor({
        ...this.#state,
        binding: receipt.binding,
        sourceCount: nextSource,
        lineCount,
        summary: summaryFor(receipt, review.preparation, lineCount, nextSource),
        decisionAt: null,
      });
      await this.#save(state);
      return state;
    });
  }

  async continueWithPreparedContext(): Promise<{ prompt: string; state: AutomaticPasteState }> {
    return this.#exclusive(async () => {
      await this.#load();
      if (this.#state?.stage !== "awaiting-decision") {
        throw new Error("No automatic paste review is awaiting a Go ahead decision.");
      }
      const store = await this.#store();
      const review = await loadReview(store, this.#state.anchor, this.#state.binding);
      const receipt = createReceiptSummary(review);
      const summary = summaryFor(receipt, review.preparation, this.#state.lineCount, this.#state.sourceCount);
      const state = viewFor({
        ...this.#state,
        stage: "active",
        binding: receipt.binding,
        summary,
        decisionAt: new Date().toISOString(),
      });
      await this.#save(state);
      return {
        state,
        prompt: summary.suggestedPrompt,
      };
    });
  }

  async cancel(): Promise<AutomaticPasteState> {
    return this.#exclusive(async () => {
      await this.#load();
      if (this.#state === null || this.#state.stage === "completed" || this.#state.stage === "cancelled") {
        throw new Error("No automatic paste review is awaiting a decision.");
      }
      const state = viewFor({
        ...this.#state,
        stage: "cancelled",
        decisionAt: new Date().toISOString(),
      });
      await this.#save(state);
      return state;
    });
  }

  async completeActiveTurn(): Promise<void> {
    await this.#exclusive(async () => {
      await this.#load();
      if (this.#state?.stage !== "active") return;
      await this.#save(viewFor({
        ...this.#state,
        stage: "completed",
      }));
    });
  }

  async retryAfterSendFailure(): Promise<void> {
    await this.#exclusive(async () => {
      await this.#load();
      if (this.#state?.stage !== "active") return;
      await this.#save(viewFor({
        ...this.#state,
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
      if (this.#state.stage !== "active") {
        return {
          decision: "deny",
          message: `Context Overflow is waiting for the user's decision on the ${this.#state.summary.percent}% evidence receipt. Choose Update evidence or Go ahead with this evidence before a durable action.`,
        };
      }
      if (this.#state.summary.verdict === "sufficient") {
        return { decision: "allow" };
      }
      return {
        decision: "caution",
        message: `The user explicitly chose to continue with ${this.#state.summary.percent}% ${this.#state.summary.verdict} evidence. Keep the recorded gaps explicit and do not infer missing facts.`,
      };
    });
  }
}

export function createAutomaticPasteWorkflow(root: string, options?: AutomaticPasteWorkflowOptions): AutomaticPasteWorkflow {
  return new AutomaticPasteWorkflow(root, options);
}
