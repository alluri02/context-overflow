import { z } from "zod";
import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { hashText, INTAKE_LIMITS, PreparationRootSchema, sourceRangeFor, utf8EstimateTokenizer } from "@context-overflow/core";
import type { AuthorizedSourceComparison, IntakeOutput, PreparationRoot } from "@context-overflow/core";
import { ingest, readSource } from "@context-overflow/intake";
import { prepareScopedContext } from "@context-overflow/reducer";
import { startPreview } from "@context-overflow/preview";
import {
  addEvidenceReview, createFactsSummary, createReceiptSummary, inspectReceipt, intakeWithEvidence,
  loadReview, receiptPage, reprepareReview,
  restoreReview, revokeReview, reviewText, safeDisplay,
} from "@context-overflow/review";
import type { ContextPipelineProjectionContext } from "@context-overflow/review";
import {
  createPluginEvidenceCoveragePorts,
  preparePipelineReview,
} from "./pipeline-composition.js";
import { configuredRetrievalCapability } from "./evidence-coverage/retrieval-capability.js";
import {
  AnchorSchema, BoundSchema, EmptySchema, FreshnessSchema, HandoffResultSchema, HandoffSchema, InspectSchema, OpenReviewSchema,
  FactsSchema, PageSchema, PLUGIN_LIMITS, PrepareSchema, ReceiptSchema, RestoreSchema, RetrieveSchema, ScopedPrepareSchema,
  RetrievalPageSchema, RevokedSchema, SourceStatusSchema, projectReceipt,
} from "./contracts.js";
import { sufficiencyLabel } from "./sufficiency-label.js";
import type { RuntimeConfig } from "./config.js";
import { cancellableStore } from "./cancellation.js";
import { PluginError, publicError } from "./errors.js";
import { approvedHandoff } from "./handoff.js";
import type { FreshContextAdapter } from "./handoff.js";
import { openConfiguredStore } from "./store.js";

const ObjectResult = z.record(z.string(), z.unknown());

function equalSourceComparisons(intake: IntakeOutput): AuthorizedSourceComparison[] {
  return intake.sources.map(({ artifact }) => ({
    status: "equal",
    captured: { sourceId: artifact.id, hash: artifact.hash },
    current: { sourceId: artifact.id, hash: artifact.hash },
    capturedFacts: { revision: null, environment: null },
    currentFacts: { revision: null, environment: null },
  }));
}

function sourceComparisonFacts() {
  return { revision: null, environment: null };
}

function configuredProjectionFactory(context: ContextPipelineProjectionContext) {
  const text = context.optimization.noise.preparedContext.context.preparedText;
  return {
    kind: "configured-handoff" as const,
    policyVersion: "projection-v1",
    textHash: hashText(text),
    text,
  };
}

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
    let review = await loadReview(store, anchor, binding);
    const capturedReceipt = createReceiptSummary(review);
    const sources: Array<{
      id: string;
      status: "match" | "mismatch" | "unavailable";
      capturedHash: string;
      currentHash: string | null;
    }> = [];
    const comparisons: AuthorizedSourceComparison[] = [];
    for (const captured of capturedReceipt.sources) {
      const configured = config.value.sources.find((source) => source.id === captured.id);
      if (configured === undefined) {
        sources.push({ id: captured.id, status: "unavailable" as const, capturedHash: captured.hash, currentHash: null });
        comparisons.push({
          status: "unavailable",
          captured: { sourceId: captured.id, hash: captured.hash },
          current: { sourceId: captured.id, hash: captured.hash },
          capturedFacts: sourceComparisonFacts(),
          currentFacts: sourceComparisonFacts(),
          reason: "The captured source is not present in the current local configuration.",
        });
        continue;
      }
      try {
        const current = await readSource(
          { kind: "file", id: configured.id, path: configured.path },
          INTAKE_LIMITS.maxSourceBytes,
          undefined,
          { signal, fileScope: config.sources },
        );
        const currentHash = hashText(current.content);
        const status = currentHash === captured.hash ? "match" as const : "mismatch" as const;
        sources.push({ id: captured.id, status, capturedHash: captured.hash, currentHash });
        comparisons.push({
          status: status === "match" ? "equal" : "mismatch",
          captured: { sourceId: captured.id, hash: captured.hash },
          current: { sourceId: captured.id, hash: currentHash },
          capturedFacts: sourceComparisonFacts(),
          currentFacts: sourceComparisonFacts(),
        });
      } catch (error) {
        if (signal.aborted) throw error;
        sources.push({ id: captured.id, status: "unavailable", capturedHash: captured.hash, currentHash: null });
        comparisons.push({
          status: "unavailable",
          captured: { sourceId: captured.id, hash: captured.hash },
          current: { sourceId: captured.id, hash: captured.hash },
          capturedFacts: sourceComparisonFacts(),
          currentFacts: sourceComparisonFacts(),
          reason: "The configured source could not be rechecked.",
        });
      }
    }
    if (review.pipeline !== undefined
      && JSON.stringify(review.pipeline.body.originalAnalysis.authorizedSourceComparisons ?? []) !== JSON.stringify(comparisons)) {
      review = await reprepareReview(store, anchor, binding, {
        authorizedSourceComparisons: comparisons,
        evidenceCoverage: createPluginEvidenceCoveragePorts(
          review.preparation.root.intake,
          {
            authorizedSourceComparisons: comparisons,
            retrievalCapability: configuredRetrievalCapability(config.value.allowContentTools),
          },
        ),
        signal,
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
    const receipt = projectReceipt(createReceiptSummary(review));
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
        return projectReceipt(createReceiptSummary(await preparePipelineReview({
          store,
          intake,
          options: {
            reductionOptions: input.options,
            projectionFactory: configuredProjectionFactory,
            authorizedSourceComparisons: equalSourceComparisons(intake),
            evidenceCoverage: createPluginEvidenceCoveragePorts(intake, {
              authorizedSourceComparisons: equalSourceComparisons(intake),
              retrievalCapability: configuredRetrievalCapability(config.value.allowContentTools),
            }),
          },
          signal,
        })));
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
        const anchor = (await prepareScopedContext(root, store)).caseHandle;
        return projectReceipt(createReceiptSummary(await preparePipelineReview({
          store,
          intake,
          options: {
            reductionOptions: input.options,
            scope: root.scope,
            anchorCaseHandle: anchor,
            projectionFactory: configuredProjectionFactory,
            authorizedSourceComparisons: equalSourceComparisons(intake),
            evidenceCoverage: createPluginEvidenceCoveragePorts(intake, {
              authorizedSourceComparisons: equalSourceComparisons(intake),
              retrievalCapability: configuredRetrievalCapability(config.value.allowContentTools),
            }),
          },
          signal,
        })));
      }),
    defineTool("context_open_review",
      "Explicitly start/reopen the loopback user preview for an independently saved anchor; this supersedes approval. Returns a URL plus a `label` carrying the authoritative Evidence Coverage score for the HUMAN to inspect and click, not permission for an agent to approve. Closing the server does not revoke a decision.",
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
          addEvidence: async (binding, evidence) => {
            const current = await loadReview(store, anchor, binding);
            const intake = intakeWithEvidence(current.preparation, evidence);
            return addEvidenceReview(store, anchor, binding, evidence, {
              evidenceCoverage: createPluginEvidenceCoveragePorts(intake, {
                retrievalCapability: configuredRetrievalCapability(config.value.allowContentTools),
              }),
            });
          },
        });
        preview = opened;
        if (signal.aborted) {
          await preview.close();
          preview = undefined;
          signal.throwIfAborted();
        }
        const receipt = projectReceipt(await inspectReceipt(store, anchor));
        return {
          url: opened.url,
          receipt,
          label: receipt.schemaVersion === 2
            ? receipt.evidenceCoverage.coverage === null
              ? "Evidence Coverage invalid — Open local review"
              : sufficiencyLabel(
                receipt.evidenceCoverage.coverage,
                receipt.evidenceCoverage.verdict,
                "Open local review",
              )
            : sufficiencyLabel(receipt.gate.sufficiency.percent, receipt.gate.sufficiency.verdict, "Open local review"),
        };
      }),
    defineTool("context_receipt",
      "Read the current bounded receipt and user decision for a saved anchor. Genuinely read-only: never opens, refreshes, approves, revokes or adopts another review.",
      AnchorSchema, ReceiptSchema, true, async ({ anchor }, signal) =>
        projectReceipt(await inspectReceipt(await scopedStore(signal), anchor))),
    defineTool("context_facts",
      "Read bounded deterministic developer-signal facts for the exact current binding. This never reads arbitrary files, runs commands, selects a model or changes a review.",
      BoundSchema, FactsSchema, true, async ({ anchor, binding }, signal) => {
        const store = await scopedStore(signal);
        const review = await loadReview(store, anchor, binding);
        return createFactsSummary(review);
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
      RestoreSchema, ReceiptSchema, false, async ({ anchor, binding, transformationId }, signal) => {
        const store = await scopedStore(signal);
        const current = await loadReview(store, anchor, binding);
        return projectReceipt(createReceiptSummary(await restoreReview(
          store,
          anchor,
          binding,
          transformationId,
          {
            evidenceCoverage: createPluginEvidenceCoveragePorts(
              current.preparation.root.intake,
              {
                ...(current.pipeline?.body.originalAnalysis.authorizedSourceComparisons === undefined
                  ? {}
                  : {
                  authorizedSourceComparisons:
                    current.pipeline.body.originalAnalysis.authorizedSourceComparisons,
                  }),
                retrievalCapability: configuredRetrievalCapability(config.value.allowContentTools),
              },
            ),
          },
        )));
      }),
    defineTool("context_reprepare",
      "Explicitly reprepare this exact review retaining restoration choices. Invalidates approval even if payload bytes are unchanged; requires a fresh human decision.",
      BoundSchema, ReceiptSchema, false, async ({ anchor, binding }, signal) => {
        const store = await scopedStore(signal);
        const current = await loadReview(store, anchor, binding);
        return projectReceipt(createReceiptSummary(await reprepareReview(
          store,
          anchor,
          binding,
          {
            evidenceCoverage: createPluginEvidenceCoveragePorts(
              current.preparation.root.intake,
              {
                ...(current.pipeline?.body.originalAnalysis.authorizedSourceComparisons === undefined
                  ? {}
                  : {
                  authorizedSourceComparisons:
                    current.pipeline.body.originalAnalysis.authorizedSourceComparisons,
                  }),
                retrievalCapability: configuredRetrievalCapability(config.value.allowContentTools),
              },
            ),
          },
        )));
      }),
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
          if (JSON.stringify(freshness.receipt.binding) === JSON.stringify(input.binding)) {
            await revokeReview(store, input.anchor, input.binding);
          }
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
