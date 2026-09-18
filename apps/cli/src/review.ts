import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { hashText } from "@context-overflow/core";
import { loadPreparedContext } from "@context-overflow/reducer";
import {
  PageRequestSchema, REVIEW_LIMITS, ReviewError, TextRequestSchema, createReceiptSummary, formatReceipt, inspectReceipt,
  prepareReviewPipeline, readStoredReview, receiptPage, reprepareReview, restoreReview, retrieveReviewContent, reviewText,
  revokeReview, safeDisplay, startReview,
} from "@context-overflow/review";
import type { ContextPipelineProjectionContext, ReceiptSummary, ReviewRetrievalTarget } from "@context-overflow/review";
import { readInteractiveBinding, recordUserDecision } from "@context-overflow/review/interactive";
import { FileSystemStore } from "@context-overflow/retrieval";
import type { ReviewStore } from "@context-overflow/retrieval";
import { startPreview } from "@context-overflow/preview";
import { InputError } from "./input.js";

const optionsByAction: Readonly<Record<string, readonly string[]>> = {
  start: ["json"],
  inspect: ["section", "source", "offset", "limit", "json"],
  text: ["view", "source", "omission", "evidence", "offset", "limit", "json"],
  retrieve: ["handle", "omission", "evidence"],
  restore: ["omission", "revision", "json"],
  reprepare: ["revision", "json"],
  approve: ["revision", "json"],
  reject: ["revision", "json"],
  revoke: ["revision"],
};

function parse(args: string[], names: readonly string[]) {
  const options: Record<string, { type: "boolean" } | { type: "string" }> = { store: { type: "string" }, case: { type: "string" } };
  for (const name of names) {
    options[name] = { type: name === "json" ? "boolean" : "string" };
  }
  const { values, tokens } = parseArgs({ args, options, strict: true, tokens: true });
  for (const name of Object.keys(options)) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new InputError("invalid-input", `Provide --${name} only once.`);
    }
  }
  const string = (name: string): string | undefined => {
    const value = values[name];
    return typeof value === "string" ? value : undefined;
  };
  const anchor = string("case");
  if (anchor === undefined) {
    throw new InputError("invalid-input", "The local review requires an independently selected --case handle.");
  }
  return { values, string, anchor, directory: string("store") ?? ".context-overflow" };
}

function integer(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (!/^(?:0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new InputError("invalid-input", "Page, revision and port options must be unsigned decimal integers.");
  }
  return Number(value);
}

function output(summary: ReceiptSummary, json: boolean): void {
  process.stdout.write(json ? `${JSON.stringify(summary, null, 2)}\n` : formatReceipt(summary));
}

async function ensurePipelineReview(store: ReviewStore, anchor: string) {
  const active = await readStoredReview(store);
  if ((active?.state.schemaVersion === 2 || active?.state.schemaVersion === 3)
    && active.state.pipeline !== null
    && active.state.anchorCaseHandle === anchor) {
    return startReview(store, anchor);
  }
  const preparation = await loadPreparedContext(store, anchor);
  if (preparation.root.schemaVersion !== 4) {
    return startReview(store, anchor);
  }
  return prepareReviewPipeline({
    store,
    intake: preparation.root.intake,
    options: {
      reductionOptions: preparation.root.options,
      ...(preparation.root.scope === undefined ? {} : { scope: preparation.root.scope }),
      projectionFactory: (context: ContextPipelineProjectionContext) => {
        const text = context.optimization.noise.preparedContext.context.preparedText;
        return { kind: "manual", policyVersion: "cli-review-v1", textHash: hashText(text), text };
      },
    },
  });
}

export interface ApprovalPrompt {
  interactive: boolean;
  write: (text: string) => void;
  readLine: (question: string) => Promise<string>;
}

export async function approveInteractively(store: ReviewStore, anchor: string, summary: ReceiptSummary, prompt: ApprovalPrompt): Promise<ReceiptSummary> {
  if (!prompt.interactive) {
    throw new ReviewError("invalid-request", "Approval requires an interactive terminal (stdin and stderr), or an explicit local preview click. Piped answers, --yes and unattended approval are not supported.");
  }
  if (summary.schemaVersion === 1 && summary.readiness.status !== "ready") {
    throw new ReviewError("unsafe-readiness", "This case is not ready. Inspect the warnings, supply missing evidence and prepare a new case before approval.");
  }
  prompt.write(formatReceipt(summary));
  const phrase = `APPROVE ${summary.binding.payloadDigest.slice(-12)} r${summary.binding.revision}`;
  const answer = await prompt.readLine(`After inspecting this exact content, type "${phrase}" to approve locally (nothing is sent): `);
  if (answer !== phrase) {
    throw new ReviewError("not-approved", "Confirmation did not match. No new approval was recorded and nothing was handed off.");
  }
  return createReceiptSummary(await recordUserDecision(store, anchor, summary.binding, "approve"));
}

export async function reviewCommand(args: string[]): Promise<void> {
  const action = args[0] ?? "";
  const names = optionsByAction[action];
  if (names === undefined) {
    throw new InputError("invalid-input", "Use review start, inspect, text, retrieve, restore, reprepare, approve, reject or revoke. Run --help for details.");
  }
  const parsed = parse(args.slice(1), names);
  const store = await FileSystemStore.open(parsed.directory, { create: false });
  if (action === "start") {
    output(createReceiptSummary(await ensurePipelineReview(store, parsed.anchor)), parsed.values.json === true);
    return;
  }
  const changesImmediately = ["restore", "reprepare", "reject", "revoke"].includes(action);
  const summary = changesImmediately ? undefined : await inspectReceipt(store, parsed.anchor);
  const binding = summary?.binding ?? await readInteractiveBinding(store, parsed.anchor);
  const revision = parsed.string("revision");
  if (revision !== undefined && integer(revision, 0) !== binding.revision) {
    throw new ReviewError("stale-review", "The requested revision is stale. Inspect the current receipt before making a decision.");
  }
  const source = parsed.string("source");
  const omission = parsed.string("omission");
  const evidence = parsed.string("evidence");
  if (action === "inspect") {
    if (summary === undefined) {
      throw new ReviewError("invalid-review", "The receipt summary is missing.");
    }
    const section = parsed.string("section");
    if (section === undefined) {
      if (source !== undefined || parsed.string("offset") !== undefined || parsed.string("limit") !== undefined) {
        throw new InputError("invalid-input", "Source and pagination options require an explicit --section.");
      }
      output(summary, parsed.values.json === true);
    } else {
      const request = {
        section, offset: integer(parsed.string("offset"), 0),
        limit: integer(parsed.string("limit"), REVIEW_LIMITS.defaultPageSize),
        ...(source === undefined ? {} : { sourceId: source }),
      };
      const page = await receiptPage(store, parsed.anchor, binding, PageRequestSchema.parse(request));
      process.stdout.write(safeDisplay(`${JSON.stringify(page, null, 2)}\n`));
    }
  } else if (action === "text") {
    const page = await reviewText(store, parsed.anchor, binding, TextRequestSchema.parse({
      view: parsed.string("view"),
      ...(source === undefined ? {} : { sourceId: source }),
      ...(omission === undefined ? {} : { transformationId: omission }),
      ...(evidence === undefined ? {} : { evidenceId: evidence }),
      offset: integer(parsed.string("offset"), 0), limit: integer(parsed.string("limit"), REVIEW_LIMITS.defaultTextSize),
    }));
    process.stdout.write(parsed.values.json === true ? `${JSON.stringify(page, null, 2)}\n`
      : `View ${page.view}; UTF-16 ${page.range.utf16.start}:${page.range.utf16.end}/${page.totalUtf16}; ${page.hash}\n`
        + `${safeDisplay(page.text)}\nNext offset: ${page.nextOffset ?? "end"}. Display escapes controls; use review retrieve for exact bytes.\n`);
  } else if (action === "retrieve") {
    const handle = parsed.string("handle");
    if ([handle, omission, evidence].filter((value) => value !== undefined).length !== 1) {
      throw new InputError("invalid-input", "review retrieve requires exactly one of --handle, --omission or --evidence.");
    }
    if (process.stdout.isTTY) {
      throw new InputError("invalid-input", "Exact retrieval may include terminal controls. Redirect stdout with a byte-preserving tool, or use review text for safe terminal display.");
    }
    let target: ReviewRetrievalTarget;
    if (handle !== undefined) {
      target = { kind: "handle", handle };
    } else if (omission !== undefined) {
      target = { kind: "omission", transformationId: omission };
    } else if (evidence !== undefined) {
      target = { kind: "evidence", evidenceId: evidence };
    } else {
      throw new InputError("invalid-input", "An exact retrieval selector is required.");
    }
    process.stdout.write(await retrieveReviewContent(store, parsed.anchor, binding, target));
  } else if (action === "restore") {
    if (omission === undefined) {
      throw new InputError("invalid-input", "Restore one exact block with --omission <transformation-id>; a shared content handle cannot select an occurrence.");
    }
    output(createReceiptSummary(await restoreReview(store, parsed.anchor, binding, omission)), parsed.values.json === true);
  } else if (action === "reprepare") {
    output(createReceiptSummary(await reprepareReview(store, parsed.anchor, binding)), parsed.values.json === true);
  } else if (action === "reject") {
    output(createReceiptSummary(await recordUserDecision(store, parsed.anchor, binding, "reject")), parsed.values.json === true);
  } else if (action === "revoke") {
    await revokeReview(store, parsed.anchor, binding);
    process.stdout.write("Review revoked. No approval can be consumed; explicitly start a fresh review before deciding again.\n");
  } else {
    if (summary === undefined) {
      throw new ReviewError("invalid-review", "A validated displayed receipt is required before requesting approval.");
    }
    const interactive = process.stdin.isTTY === true && process.stderr.isTTY === true;
    const terminal = interactive ? createInterface({ input: process.stdin, output: process.stderr, terminal: true }) : null;
    const abort = new AbortController();
    const cancel = (): void => abort.abort();
    terminal?.once("SIGINT", cancel);
    terminal?.once("close", cancel);
    try {
      const result = await approveInteractively(store, parsed.anchor, summary, {
        interactive,
        write: (text) => { process.stderr.write(text); },
        readLine: async (question) => {
          if (terminal === null) {
            throw new ReviewError("invalid-request", "A real interactive terminal is required for approval.");
          }
          try {
            return await terminal.question(question, { signal: abort.signal });
          } catch (error) {
            if (error instanceof Error && error.name === "AbortError") {
              throw new ReviewError("not-approved", "Approval cancelled. Nothing was handed off.");
            }
            throw error;
          }
        },
      });
      output(result, parsed.values.json === true);
    } finally {
      terminal?.close();
    }
  }
}

export async function previewCommand(args: string[]): Promise<void> {
  const parsed = parse(args, ["port"]);
  const port = integer(parsed.string("port"), 0);
  const store = await FileSystemStore.open(parsed.directory, { create: false });
  await ensurePipelineReview(store, parsed.anchor);
  let preview: Awaited<ReturnType<typeof startPreview>>;
  try {
    preview = await startPreview({ store, caseHandle: parsed.anchor, port, openReview: false });
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "EADDRINUSE")) {
      throw new InputError("invalid-input", error.code === "ENOENT"
        ? "The local preview assets are missing. Run npm run build before starting preview."
        : "That loopback port is busy. Use --port 0 to select an available port.");
    }
    throw error;
  }
  process.stdout.write(`Local preview: ${preview.url}\nA fresh review supersedes any previous active review in this store. Browser refresh is read-only.\nOnly same-origin loopback data access; no models, external services, telemetry or agent handoff. Press Ctrl+C to stop.\n`);
  const stop = (): void => {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    void preview.close().catch(() => {
      process.stderr.write("Context Overflow: the local preview could not close cleanly.\n");
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
