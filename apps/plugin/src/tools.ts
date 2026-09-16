import { z } from "zod";
import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { deriveDeveloperSignals, deriveMissingFacts, deriveModelFitFacts, deriveReductionFacts, deriveRepetitionCandidates, deriveRepetitionFacts, deriveSourceMatches, hashText, INTAKE_LIMITS, PreparationRootSchema, sourceRangeFor, utf8EstimateTokenizer, withExactContentMatches } from "@context-overflow/core";
import type { PreparationRoot } from "@context-overflow/core";
import { ingest, readSource } from "@context-overflow/intake";
import { loadPreparedContext, prepareContext, prepareScopedContext } from "@context-overflow/reducer";
import { startPreview } from "@context-overflow/preview";
import {
  addEvidenceReview, createReceiptSummary, inspectReceipt, receiptPage, reprepareReview, restoreReview, revokeReview,
  reviewText, safeDisplay, startReview,
} from "@context-overflow/review";
import {
  AnchorSchema, BoundSchema, EmptySchema, FreshnessSchema, HandoffResultSchema, HandoffSchema, InspectSchema, OpenReviewSchema,
  FactsSchema, PageSchema, PLUGIN_LIMITS, PrepareSchema, ReceiptSchema, RestoreSchema, RetrieveSchema, ScopedPrepareSchema,
  RetrievalPageSchema, RevokedSchema, SourceStatusSchema, projectReceipt,
} from "./contracts.js";
import type { RuntimeConfig } from "./config.js";
import { cancellableStore } from "./cancellation.js";
import { PluginError, publicError } from "./errors.js";
import { approvedHandoff } from "./handoff.js";
import type { FreshContextAdapter } from "./handoff.js";
import { openConfiguredStore } from "./store.js";

const ObjectResult = z.record(z.string(), z.unknown());

function defineTool<I extends z.ZodType, O extends z.ZodType>(
  name: string, description: string, input: I, output: O, readOnly: boolean,
  run: (input: z.output<I>, signal: AbortSignal) => Promise<unknown>,
) {
  const metadata = ToolSchema.parse({
    name, description,
    inputSchema: { type: "object", ...z.toJSONSchema(input, { io: "input" }) },
    outputSchema: { type: "object", ...z.toJSONSchema(output) },
    annotations: {
      readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly,
      openWorldHint: name === "context_handoff",
    },
  });
  return {
    metadata,
    async invoke(value: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
      if (Buffer.byteLength(JSON.stringify(value)) > PLUGIN_LIMITS.maxRequestBytes) {
        throw new PluginError("request-limit", "Tool arguments exceed 32 KiB; select local files instead of pasting source text.");
      }
      signal.throwIfAborted();
      const parsed = input.parse(value);
      const result = await run(parsed, signal);
      signal.throwIfAborted();
      const checked = output.safeParse(result);
      if (!checked.success) {
        throw new PluginError("invalid-result", "The operation returned an invalid result contract; nothing is returned as success.");
      }
      return ObjectResult.parse(checked.data);
    },
  };
}

export interface ToolRuntimeOptions {
  readonly adapter?: FreshContextAdapter;
  readonly onError?: (code: string) => void;
}

export function createToolRuntime(config: RuntimeConfig, options: ToolRuntimeOptions = {}) {
  const onError = options.onError ?? ((code: string) => { process.stderr.write(`Context Overflow: [${code}]\n`); });
  let preview: Awaited<ReturnType<typeof startPreview>> | undefined;
  let active: Promise<Record<string, unknown>> | undefined;
  const shutdown = new AbortController();

  async function openStore(signal: AbortSignal, create = false) {
    return openConfiguredStore(config, signal, create);
  }
  async function scopedStore(signal: AbortSignal, create = false) {
    return cancellableStore(await openStore(signal, create), signal);
  }
  async function checkFreshness(
    store: Awaited<ReturnType<typeof scopedStore>>, anchor: string, binding: z.output<typeof BoundSchema>["binding"], signal: AbortSignal,
  ) {
    await receiptPage(store, anchor, binding, { section: "warnings", offset: 0, limit: 1 });
    const receipt = projectReceipt(await inspectReceipt(store, anchor));
    const sources = [];
    for (const captured of receipt.sources) {
      const configured = config.value.sources.find((source) => source.id === captured.id);
      if (configured === undefined) {
        sources.push({ id: captured.id, status: "unavailable" as const, capturedHash: captured.hash, currentHash: null });
        continue;
      }
      const current = await readSource(
        { kind: "file", id: configured.id, path: configured.path },
        INTAKE_LIMITS.maxSourceBytes,
        undefined,
        { signal, fileScope: config.sources },
      );
      const currentHash = hashText(current.content);
      sources.push({
        id: captured.id,
        status: currentHash === captured.hash ? "match" as const : "mismatch" as const,
        capturedHash: captured.hash,
        currentHash,
      });
    }
    const status = sources.some((source) => source.status === "mismatch")
      ? "mismatch" as const
      : sources.some((source) => source.status === "unavailable") ? "unavailable" as const : "match" as const;
    const differences = sources.filter((source) => source.status !== "match").map((source) => ({
      field: "source-content-hash" as const,
      sourceId: source.id,
      capturedValue: source.capturedHash,
      currentValue: source.currentHash,
    }));
    return FreshnessSchema.parse({
      kind: "context-overflow-freshness", status, receipt, sources,
      comparison: {
        captured: binding,
        current: receipt.binding,
        comparedFields: ["package-digest", "payload-digest", "anchor-revision", "case-revision", "source-content-hash"],
        differences,
      },
    });
  }

  const tools = [
    defineTool("context_sources",
      "List only the source IDs explicitly selected in the owner's local configuration. Does not read source contents or create a store.",
      EmptySchema, SourceStatusSchema, true, async () => ({
        sourceIds: config.value.sources.map((source) => source.id), contentToolsEnabled: config.value.allowContentTools,
        handoffConfigured: options.adapter !== undefined, storeSelection: "fixed-by-local-config",
      })),
    defineTool("context_prepare",
      "Explicitly prepare selected local source IDs with the shared intake/reducer and start a NEW pending review. Supersedes approval in this configured store, even for identical bytes. Returns receipt metadata only, never raw sources or prepared text.",
      PrepareSchema, ReceiptSchema, false, async (input, signal) => {
        const sources = input.sourceIds.map((id) => {
          const source = config.value.sources.find((item) => item.id === id);
          if (source === undefined) {
            throw new PluginError("source-not-selected", "A source ID is not selected in the local owner-controlled configuration. Tools cannot add paths or read arbitrary files.");
          }
          return { kind: "file" as const, id, path: source.path };
        });
        const intake = await ingest({
          sources, request: input.request, ...(input.intent === undefined ? {} : { intent: input.intent }),
        }, undefined, { signal, fileScope: config.sources });
        const store = await scopedStore(signal, true);
        const prepared = await prepareContext(intake, store, input.options);
        return projectReceipt(createReceiptSummary(await startReview(store, prepared.caseHandle)));
      }),
    defineTool("context_prepare_scoped",
      "Explicitly prepare configured source IDs around developer-selected UTF-16 ranges. Excluded bytes remain exactly retrievable; returns only the sufficiency-scored receipt metadata.",
      ScopedPrepareSchema, ReceiptSchema, false, async (input, signal) => {
        const sources = input.sourceIds.map((id) => {
          const source = config.value.sources.find((item) => item.id === id);
          if (source === undefined) {
            throw new PluginError("source-not-selected", "A source ID is not selected in the local owner-controlled configuration.");
          }
          return { kind: "file" as const, id, path: source.path };
        });
        const intake = await ingest({
          sources, request: input.request, ...(input.intent === undefined ? {} : { intent: input.intent }),
        }, undefined, { signal, fileScope: config.sources });
        const artifacts = new Map(intake.sources.map(({ artifact }) => [artifact.id, artifact]));
        const ranges = input.ranges.map((range) => {
          const artifact = artifacts.get(range.sourceId);
          if (artifact === undefined) {
            throw new PluginError("source-not-selected", "A scoped range names a source that was not ingested.");
          }
          const exactRange = sourceRangeFor(artifact.content, range.start, range.end);
          return {
            artifactId: range.sourceId,
            range: exactRange,
            expectedHash: hashText(artifact.content.slice(range.start, range.end)),
            role: range.role,
          };
        });
        const root = PreparationRootSchema.parse({
          schemaVersion: 3,
          method: "reversible-scoped-v1",
          intake,
          options: input.options,
          tokenizer: utf8EstimateTokenizer.descriptor,
          scope: { kind: "explicit-source-range", ranges },
        }) as Extract<PreparationRoot, { schemaVersion: 3 }>;
        const store = await scopedStore(signal, true);
        const prepared = await prepareScopedContext(root, store);
        return projectReceipt(createReceiptSummary(await startReview(store, prepared.caseHandle)));
      }),
    defineTool("context_open_review",
      "Explicitly start/reopen the loopback user preview for an independently saved anchor; this supersedes approval. Returns a URL for the HUMAN to inspect and click, not permission for an agent to approve. Closing the server does not revoke a decision.",
      AnchorSchema, OpenReviewSchema, false, async ({ anchor }, signal) => {
        if (preview !== undefined) {
          await preview.close();
          preview = undefined;
        }
        const store = await openStore(signal);
        const opened = await startPreview({
          store,
          caseHandle: anchor,
          onError,
          addEvidence: (binding, evidence) => addEvidenceReview(store, anchor, binding, evidence),
        });
        preview = opened;
        if (signal.aborted) {
          await preview.close();
          preview = undefined;
          signal.throwIfAborted();
        }
        return { url: opened.url, receipt: projectReceipt(await inspectReceipt(store, anchor)) };
      }),
    defineTool("context_receipt",
      "Read the current bounded receipt and user decision for a saved anchor. Genuinely read-only: never opens, refreshes, approves, revokes or adopts another review.",
      AnchorSchema, ReceiptSchema, true, async ({ anchor }, signal) =>
        projectReceipt(await inspectReceipt(await scopedStore(signal), anchor))),
    defineTool("context_facts",
      "Read bounded deterministic developer-signal facts for the exact current binding. This never reads arbitrary files, runs commands, selects a model or changes a review.",
      BoundSchema, FactsSchema, true, async ({ anchor, binding }, signal) => {
        const store = await scopedStore(signal);
        const receipt = await inspectReceipt(store, anchor);
        if (JSON.stringify(receipt.binding) !== JSON.stringify(binding)) throw new PluginError("stale-context", "The supplied binding is not current.");
        const prepared = await loadPreparedContext(store, receipt.binding.caseHandle);
        const sources = prepared.root.intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name, content: artifact.content }));
        const evidence = prepared.document.context.evidenceManifest;
        const repetition = deriveRepetitionCandidates(sources, evidence);
        const missingFacts = deriveMissingFacts(receipt.gate.sufficiency);
        const sourceMatches = withExactContentMatches(
          deriveSourceMatches(evidence, sources),
          prepared.root.intake.sources.filter(({ artifact }) => artifact.metadata.origin === "local-review-upload").map(({ artifact }) => artifact.content),
          prepared.root.intake.sources.filter(({ artifact }) => artifact.metadata.origin === "local-file").map(({ artifact }) => ({ id: artifact.id, content: artifact.content })),
        );
        const signals = deriveDeveloperSignals({ sufficiency: receipt.gate.sufficiency, evidence, warnings: prepared.document.context.warnings, transformations: prepared.document.context.transformations, readiness: prepared.document.context.readiness, sourceCount: sources.length, sourceMatches, repetitionFacts: deriveRepetitionFacts(prepared.document.context.transformations, evidence), missingFactsReport: missingFacts, hasCurrentBinding: true });
        return {
          kind: "context-overflow-facts", signals, sourceMatches, repetitionCandidates: repetition, missingFacts,
          reduction: deriveReductionFacts(
            prepared.root.intake.sources.reduce((bytes, { artifact }) => bytes + artifact.byteLength, 0),
            prepared.document.context.preparedText,
            prepared.document.tokenChange,
            prepared.document.context.transformations,
            null,
            { scopeKind: (prepared.root.schemaVersion === 3 || prepared.root.schemaVersion === 4) && prepared.root.scope !== undefined ? prepared.root.scope.kind : "whole-intake", mandatoryEvidencePreserved: true },
          ),
          modelFit: deriveModelFitFacts(prepared.root.intake.request ?? ""),
        };
      }),
    defineTool("context_freshness",
      "Recheck only configured local sources against their captured exact hashes. Returns the canonical sufficiency-scored receipt with match, mismatch or unavailable status; timestamps alone never imply staleness.",
      BoundSchema, FreshnessSchema, true, async ({ anchor, binding }, signal) => {
        const store = await scopedStore(signal);
        return checkFreshness(store, anchor, binding, signal);
      }),
    defineTool("context_inspect",
      "Read a bounded provenance/evidence metadata ledger page for the exact binding. No evidence content, raw source or local diagnostic document. Default 25, maximum 100 rows.",
      InspectSchema, PageSchema, true, async ({ anchor, binding, request }, signal) =>
        receiptPage(await scopedStore(signal), anchor, binding, request)),
    defineTool("context_retrieve",
      "Explicitly read a selected source/payload/omission/evidence page only when the local owner enabled allowContentTools. Default safe display; base64 preserves exact UTF-8 bytes. This adds selected bytes to THIS conversation; use the local preview for private inspection instead.",
      RetrieveSchema, RetrievalPageSchema, true, async ({ anchor, binding, request, encoding }, signal) => {
        if (!config.value.allowContentTools) {
          throw new PluginError("content-tools-disabled", "Content reading into the host conversation is disabled by the local owner. Inspect originals privately in the preview/CLI; only an explicit local configuration change enables this tool.");
        }
        const { text, ...page } = await reviewText(await scopedStore(signal), anchor, binding, request);
        return { ...page, encoding, content: encoding === "base64" ? Buffer.from(text).toString("base64") : safeDisplay(text) };
      }),
    defineTool("context_restore",
      "Explicitly restore one exact omission in the current binding, validate a new case and invalidate approval. Requires fresh human review; never approves or invokes a model.",
      RestoreSchema, ReceiptSchema, false, async ({ anchor, binding, transformationId }, signal) =>
        projectReceipt(createReceiptSummary(await restoreReview(await scopedStore(signal), anchor, binding, transformationId)))),
    defineTool("context_reprepare",
      "Explicitly reprepare this exact review retaining restoration choices. Invalidates approval even if payload bytes are unchanged; requires a fresh human decision.",
      BoundSchema, ReceiptSchema, false, async ({ anchor, binding }, signal) =>
        projectReceipt(createReceiptSummary(await reprepareReview(await scopedStore(signal), anchor, binding)))),
    defineTool("context_revoke",
      "Explicitly invalidate this exact review without handing off. Cannot retract bytes already sent by an earlier authorized call.",
      BoundSchema, RevokedSchema, false, async ({ anchor, binding }, signal) => {
        await revokeReview(await scopedStore(signal), anchor, binding);
        return { status: "invalidated", anchor };
      }),
    defineTool("context_handoff",
      "Revalidate a HUMAN-issued decision for the independently saved anchor and full binding, then send ONLY frozen approved preparedText to a NEW isolated read-only Copilot session with all tools denied. Explicit configured model/auth required. One call, no retries, no old conversation or arbitrary extra prompt.",
      HandoffSchema, HandoffResultSchema, false, async (input, signal) => {
        if (options.adapter === undefined) {
          throw new PluginError("handoff-unavailable", "Configure an installed supported Copilot executable and explicit model locally, authenticate through the host, then restart this server. No model or provider is guessed.");
        }
        const store = await scopedStore(signal);
        const freshness = await checkFreshness(store, input.anchor, input.binding, signal);
        if (freshness.status !== "match") {
          await revokeReview(store, input.anchor, input.binding);
          throw new PluginError("stale-context", "A configured source changed or could not be rechecked after capture. The approval was invalidated; prepare and review the current source before handoff.");
        }
        return approvedHandoff(store, input, options.adapter, signal);
      }),
  ];

  return {
    list: () => tools.map((tool) => tool.metadata),
    async call(name: string, input: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
      const tool = tools.find((entry) => entry.metadata.name === name);
      if (tool === undefined) {
        throw new PluginError("unknown-tool", "Unknown tool; use tools/list. There is deliberately no machine approval tool.");
      }
      if (active !== undefined) {
        throw new PluginError("busy", "One operation is already running in this server. Cancel or wait; calls are not silently queued or retried.");
      }
      const timeout = name === "context_handoff" ? config.value.copilot?.timeoutMs ?? PLUGIN_LIMITS.operationTimeoutMs : PLUGIN_LIMITS.operationTimeoutMs;
      const combined = AbortSignal.any([signal, shutdown.signal, AbortSignal.timeout(timeout)]);
      active = tool.invoke(input, combined);
      try {
        return await active;
      } catch (error) {
        if (combined.aborted) {
          throw new DOMException("The operation was interrupted.",
            combined.reason instanceof Error && combined.reason.name === "TimeoutError" ? "TimeoutError" : "AbortError");
        }
        throw error;
      } finally {
        active = undefined;
      }
    },
    async close(): Promise<void> {
      shutdown.abort(new DOMException("Server is shutting down.", "AbortError"));
      if (active !== undefined) {
        await active.catch((error: unknown) => { onError(publicError(error).code); });
      }
      if (preview !== undefined) {
        await preview.close();
        preview = undefined;
      }
    },
  };
}
