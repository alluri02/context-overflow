import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { classifyArtifact } from "@context-overflow/classifiers";
import { RetrievalHandleSchema, countTokens, utf8EstimateTokenizer } from "@context-overflow/core";
import { ingest } from "@context-overflow/intake";
import { prepareContext } from "@context-overflow/reducer";
import { FileSystemStore } from "@context-overflow/retrieval";
import {
  ReviewBindingSchema,
  addEvidenceReview,
  createReceiptSummary,
  loadReview,
  startReview,
} from "@context-overflow/review";
import type { ReceiptSummary } from "@context-overflow/review";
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

const SummarySchema = z.strictObject({
  lineCount: z.number().int().positive(),
  sourceCount: z.number().int().positive(),
  percent: z.number().int().min(0).max(100),
  verdict: z.enum(["insufficient", "partial", "sufficient"]),
  scoringV2: z.discriminatedUnion("status", [
    z.strictObject({
      status: z.literal("scored"),
      percent: z.number().int().min(0).max(100),
      effectiveVerdict: z.enum(["insufficient", "triage-only", "conditional", "actionable", "strong", "blocked", "quarantined"]),
    }),
    z.strictObject({
      status: z.literal("unavailable"),
      reason: z.enum(["explicit-profile-required", "validated-reduction-required", "failed-integrity", "target-identity-required"]),
    }),
  ]).nullable().default(null),
  decision: z.enum(["proceed", "gather-more-evidence"]),
  readiness: z.enum(["unvalidated", "ready", "needs-evidence", "blocked"]),
  statement: z.string().min(1),
  originalTokens: z.number().int().nonnegative(),
  preparedTokens: z.number().int().nonnegative(),
  savedTokens: z.number().int().nonnegative(),
  savedPercent: z.number().int().min(0).max(100),
  missing: z.array(z.string().min(1)),
  namedButAbsent: z.array(z.string().min(1)),
  tokenizer: z.string().min(1),
  tokenMethod: z.enum(["exact", "estimate"]),
});

const StateSchema = z.strictObject({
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

export type AutomaticPasteSummary = z.infer<typeof SummarySchema>;
export type AutomaticPasteState = z.infer<typeof StateSchema>;

export type AutomaticPastePromptResult =
  | { kind: "pass" }
  | { kind: "review"; modifiedPrompt: string; additionalContext: string; summary: AutomaticPasteSummary }
  | { kind: "reminder"; modifiedPrompt: string; additionalContext: string; summary: AutomaticPasteSummary };

function countLines(text: string): number {
  return text.length === 0 ? 0 : text.split(/\r\n|\n|\r/).length;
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
  const lines = prompt.split(/\r\n|\n|\r/);
  const first = lines.findIndex((line) => line.trim().length > 0);
  if (first === -1) {
    return { request: DEFAULT_REQUEST, content: prompt };
  }
  const blank = lines.findIndex((line, index) => index > first && line.trim().length === 0);
  const candidateEnd = blank > first && blank - first <= 4 ? blank : first + 1;
  const candidate = lines.slice(first, candidateEnd).join(" ").trim();
  const looksLikeRequest = candidate.length <= 1_000
    && (/[?]$/.test(candidate)
      || /\b(?:analy[sz]e|debug|diagnose|explain|find|fix|help|implement|investigate|review|summarize|what|why|how)\b/i.test(candidate));
  if (!looksLikeRequest) {
    return { request: DEFAULT_REQUEST, content: prompt };
  }
  const content = lines.slice(blank > first ? blank + 1 : first + 1).join("\n");
  return content.trim().length > 0
    ? { request: candidate, content }
    : { request: DEFAULT_REQUEST, content: prompt };
}

function summaryFor(receipt: ReceiptSummary, lineCount: number, sourceCount: number): AutomaticPasteSummary {
  const originalTokens = receipt.tokenChange.before.count;
  const preparedTokens = receipt.tokenChange.after.count;
  const savedTokens = Math.max(0, originalTokens - preparedTokens);
  const savedPercent = originalTokens === 0 ? 0 : Math.round(savedTokens / originalTokens * 100);
  return SummarySchema.parse({
    lineCount,
    sourceCount,
    percent: receipt.gate.sufficiency.percent,
    verdict: receipt.gate.sufficiency.verdict,
    scoringV2: receipt.sufficiencyV2.status === "scored"
      ? {
        status: "scored",
        percent: receipt.sufficiencyV2.report.composite.percent,
        effectiveVerdict: receipt.sufficiencyV2.report.effectiveVerdict,
      }
      : { status: "unavailable", reason: receipt.sufficiencyV2.reason },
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
    tokenizer: `${receipt.tokenChange.after.tokenizer.name} v${receipt.tokenChange.after.tokenizer.version}`,
    tokenMethod: receipt.tokenChange.after.tokenizer.method,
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
    ...(summary.scoringV2 === null
      ? ["Shadow v2 prepared score: unavailable for this legacy paste state."]
      : summary.scoringV2.status === "scored"
        ? [`Shadow v2 prepared score: ${summary.scoringV2.percent}% (${summary.scoringV2.effectiveVerdict}); v1 remains enforcement authority.`]
        : [`Shadow v2 prepared score unavailable: ${summary.scoringV2.reason}.`]),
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

function warningBanner(summary: AutomaticPasteSummary): string {
  if (summary.verdict === "sufficient") return "";
  return [
    summary.verdict === "insufficient"
      ? "[CONTEXT OVERFLOW - USER APPROVED INCOMPLETE EVIDENCE]"
      : "[CONTEXT OVERFLOW - USER APPROVED PARTIAL EVIDENCE]",
    `Evidence sufficiency: ${summary.percent}% (${summary.verdict}).`,
    "The user explicitly chose to continue with the reduced context despite the following gaps:",
    ...summary.missing.map((gap) => `- ${gap}`),
    ...(summary.namedButAbsent.length === 0
      ? []
      : ["Files named by the evidence but not supplied:", ...summary.namedButAbsent.map((name) => `- ${name}`)]),
    "Do not assert a root cause that depends on absent evidence. State uncertainty and identify what would resolve it.",
    "",
  ].join("\n");
}

function viewFor(state: AutomaticPasteState): AutomaticPasteState {
  return StateSchema.parse(state);
}

export class AutomaticPasteWorkflow {
  readonly #root: string;
  readonly #storePath: string;
  readonly #statePath: string;
  #loaded = false;
  #state: AutomaticPasteState | null = null;
  #tail: Promise<void> = Promise.resolve();

  constructor(root: string) {
    this.#root = root;
    this.#storePath = join(root, "store");
    this.#statePath = join(root, "state.json");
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
      this.#state = StateSchema.parse(JSON.parse(await readFile(this.#statePath, "utf8")));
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
    return FileSystemStore.open(this.#storePath, { create });
  }

  async handlePrompt(prompt: string): Promise<AutomaticPastePromptResult> {
    return this.#exclusive(async () => {
      await this.#load();
      if (prompt.startsWith(AUTOMATIC_PASTE_PROMPT_PREFIX)) {
        return { kind: "pass" };
      }
      if (this.#state?.stage === "awaiting-decision") {
        if (isAutomaticPaste(prompt)) {
          const receipt = createReceiptSummary(await addEvidenceReview(
            await this.#store(),
            this.#state.anchor,
            this.#state.binding,
            {
              id: `chat-paste-${this.#state.sourceCount + 1}`,
              name: `Chat paste ${this.#state.sourceCount + 1}`,
              content: prompt,
            },
          ));
          const state = viewFor({
            ...this.#state,
            binding: receipt.binding,
            sourceCount: this.#state.sourceCount + 1,
            lineCount: this.#state.lineCount + countLines(prompt),
            summary: summaryFor(receipt, this.#state.lineCount + countLines(prompt), this.#state.sourceCount + 1),
            decisionAt: null,
          });
          await this.#save(state);
          return {
            kind: "review",
            modifiedPrompt: reviewPrompt(state.summary, state.request),
            additionalContext: reviewContext(),
            summary: state.summary,
          };
        }
        return {
          kind: "reminder",
          modifiedPrompt: reviewPrompt(this.#state.summary, this.#state.request),
          additionalContext: reviewContext(),
          summary: this.#state.summary,
        };
      }
      if (this.#state?.stage === "active") {
        return { kind: "pass" };
      }
      if (!isAutomaticPaste(prompt)) {
        return { kind: "pass" };
      }
      const { request, content } = splitRequestAndContent(prompt);
      const store = await this.#store(true);
      const intake = await ingest({
        sources: [{ kind: "text", id: "chat-paste-1", content }],
        request,
      });
      const prepared = await prepareContext(intake, store);
      const receipt = createReceiptSummary(await startReview(store, prepared.caseHandle));
      const summary = summaryFor(receipt, countLines(prompt), 1);
      const state = viewFor({
        schemaVersion: 1,
        stage: "awaiting-decision",
        anchor: receipt.binding.anchorCaseHandle,
        binding: receipt.binding,
        request,
        sourceCount: 1,
        lineCount: countLines(prompt),
        summary,
        decisionAt: null,
      });
      await this.#save(state);
      return {
        kind: "review",
        modifiedPrompt: reviewPrompt(summary, request),
        additionalContext: reviewContext(),
        summary,
      };
    });
  }

  async current(): Promise<AutomaticPasteState | null> {
    return this.#exclusive(async () => {
      await this.#load();
      return this.#state === null ? null : viewFor(this.#state);
    });
  }

  async addEvidence(content: string): Promise<AutomaticPasteState> {
    return this.#exclusive(async () => {
      await this.#load();
      if (this.#state?.stage !== "awaiting-decision") {
        throw new Error("No automatic paste review is awaiting evidence.");
      }
      const nextSource = this.#state.sourceCount + 1;
      const receipt = createReceiptSummary(await addEvidenceReview(
        await this.#store(),
        this.#state.anchor,
        this.#state.binding,
        { id: `chat-paste-${nextSource}`, name: `Chat paste ${nextSource}`, content },
      ));
      const lineCount = this.#state.lineCount + countLines(content);
      const state = viewFor({
        ...this.#state,
        binding: receipt.binding,
        sourceCount: nextSource,
        lineCount,
        summary: summaryFor(receipt, lineCount, nextSource),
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
      const summary = summaryFor(receipt, this.#state.lineCount, this.#state.sourceCount);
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
        prompt: [
          AUTOMATIC_PASTE_PROMPT_PREFIX,
          warningBanner(summary),
          state.request,
          "",
          review.preparation.document.context.preparedText,
        ].filter((part) => part.length > 0).join("\n"),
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

export function createAutomaticPasteWorkflow(root: string): AutomaticPasteWorkflow {
  return new AutomaticPasteWorkflow(root);
}
