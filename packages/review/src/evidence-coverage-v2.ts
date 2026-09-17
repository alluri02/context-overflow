import { z } from "zod";
import {
  EvidenceCoverageV2AdapterError,
  EvidenceCoverageV2IdentitySchema,
  EvidenceCoverageV2ProjectionSchema,
  evaluateEvidenceCoverageV2,
  hashText,
  unavailableEvidenceCoverageV2,
} from "@context-overflow/core";
import type {
  EvidenceCoverageV2AssessmentEnvelope,
  EvidenceCoverageV2BindingContext,
  EvidenceCoverageV2Identity,
  EvidenceCoverageV2Projection,
  EvidenceCoverageV2UnavailableReason,
} from "@context-overflow/core";
import type { JournalHead, JournalVersion, ReviewStore } from "@context-overflow/retrieval";
import { ReviewError } from "./contracts.js";
import { assertCurrent } from "./workflow.js";
import type { ValidatedReview } from "./workflow.js";

export const EVIDENCE_COVERAGE_V2_PROVIDER_TIMEOUT_MS = 30_000;

export type EvidenceCoverageV2Provider = (
  context: EvidenceCoverageV2BindingContext,
  signal: AbortSignal,
) => EvidenceCoverageV2AssessmentEnvelope | undefined
  | Promise<EvidenceCoverageV2AssessmentEnvelope | undefined>;

export interface EvidenceCoverageV2ComputeOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly onDiagnostic?: (code: EvidenceCoverageV2UnavailableReason) => void;
}

const StoredEvidenceCoverageV2PointerSchema = z.strictObject({
  schemaVersion: z.literal(1),
  identity: EvidenceCoverageV2IdentitySchema,
  projectionHandle: z.string().regex(/^blob:sha256:[0-9a-f]{64}$/),
  projectionDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
});

function version(head: JournalHead | null): JournalVersion {
  return { revision: head?.revision ?? 0, digest: head?.digest ?? null };
}

function sameIdentity(
  left: EvidenceCoverageV2Identity,
  right: EvidenceCoverageV2Identity,
): boolean {
  return left.caseHandle === right.caseHandle
    && left.packageId === right.packageId
    && left.packageDigest === right.packageDigest
    && left.payloadDigest === right.payloadDigest
    && left.preparationRevision === right.preparationRevision
    && left.preparationDigest === right.preparationDigest;
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

export function evidenceCoverageV2ContextFor(
  review: ValidatedReview,
): EvidenceCoverageV2BindingContext {
  const { document, root } = review.preparation;
  const preparationDigest = review.binding.casePreparation.digest;
  if (preparationDigest === null) {
    throw new ReviewError("invalid-review", "The current package has no preparation digest.");
  }
  const requestedOutcome = root.intake.intent.intent === "implement"
    ? "bug-fix" as const : "ci-diagnosis" as const;
  return deepFreeze({
    identity: {
      caseHandle: review.binding.caseHandle,
      packageId: document.context.id,
      packageDigest: review.binding.packageDigest,
      payloadDigest: review.binding.payloadDigest,
      preparationRevision: review.binding.casePreparation.revision,
      preparationDigest,
    },
    request: {
      id: "request-classification",
      kind: "request-classification",
      requestDigest: hashText(JSON.stringify({
        request: root.intake.request,
        classification: root.intake.intent,
      })),
      classification: root.intake.intent,
      requestedOutcome,
    },
    evidenceOccurrences: document.context.evidenceManifest.map((span, index) => {
      const coverage = document.evidenceCoverage[index];
      if (coverage === undefined || coverage.evidenceId !== span.id) {
        throw new ReviewError(
          "invalid-review",
          "The prepared evidence manifest is missing its exact visibility and retrieval binding.",
        );
      }
      return {
        evidenceId: span.id,
        sourceId: span.artifactId,
        range: span.range,
        category: span.category,
        hash: span.hash,
        visible: coverage.outputRange !== null,
        retrievalHandle: coverage.storage.handle,
      };
    }),
  });
}

async function storedProjection(
  store: ReviewStore,
  review: ValidatedReview,
  onDiagnostic?: EvidenceCoverageV2ComputeOptions["onDiagnostic"],
): Promise<EvidenceCoverageV2Projection> {
  const context = evidenceCoverageV2ContextFor(review);
  let head: JournalHead | null;
  try {
    head = await store.readJournal("evidence-coverage-v2", context.identity.caseHandle);
  } catch {
    onDiagnostic?.("optimizer-assessment-malformed");
    return unavailableEvidenceCoverageV2("optimizer-assessment-malformed");
  }
  if (head === null) {
    return unavailableEvidenceCoverageV2("optimizer-assessment-missing");
  }
  const pointer = StoredEvidenceCoverageV2PointerSchema.safeParse(
    (() => {
      try {
        return JSON.parse(Buffer.from(head.bytes).toString("utf8"));
      } catch {
        return null;
      }
    })(),
  );
  if (!pointer.success) {
    onDiagnostic?.("optimizer-assessment-malformed");
    return unavailableEvidenceCoverageV2("optimizer-assessment-malformed");
  }
  if (!sameIdentity(pointer.data.identity, context.identity)) {
    onDiagnostic?.("optimizer-assessment-stale-identity");
    return unavailableEvidenceCoverageV2("optimizer-assessment-stale-identity");
  }
  try {
    const bytes = await store.getBlob(pointer.data.projectionHandle);
    if (hashText(Buffer.from(bytes).toString("utf8")) !== pointer.data.projectionDigest
      || pointer.data.projectionHandle !== `blob:${pointer.data.projectionDigest}`) {
      throw new Error("Projection pointer digest mismatch.");
    }
    const projection = EvidenceCoverageV2ProjectionSchema.parse(
      JSON.parse(Buffer.from(bytes).toString("utf8")),
    );
    if (projection.status === "available"
      && !sameIdentity(projection.identity, context.identity)) {
      onDiagnostic?.("optimizer-assessment-stale-identity");
      return unavailableEvidenceCoverageV2("optimizer-assessment-stale-identity");
    }
    return deepFreeze(projection);
  } catch {
    onDiagnostic?.("optimizer-assessment-malformed");
    return unavailableEvidenceCoverageV2("optimizer-assessment-malformed");
  }
}

async function persistProjection(
  store: ReviewStore,
  review: ValidatedReview,
  projection: EvidenceCoverageV2Projection,
): Promise<void> {
  const context = evidenceCoverageV2ContextFor(review);
  const bytes = Buffer.from(JSON.stringify(projection));
  const projectionDigest = hashText(bytes.toString("utf8"));
  const projectionHandle = await store.putBlob(bytes);
  if (projectionHandle !== `blob:${projectionDigest}`) {
    throw new ReviewError(
      "invalid-review",
      "The evidence-coverage sidecar store did not return its exact content-addressed handle.",
    );
  }
  const current = await store.readJournal("evidence-coverage-v2", context.identity.caseHandle);
  await store.appendJournal(
    "evidence-coverage-v2",
    context.identity.caseHandle,
    version(current),
    Buffer.from(JSON.stringify({
      schemaVersion: 1,
      identity: context.identity,
      projectionHandle,
      projectionDigest,
    })),
  );
}

function unavailableReason(error: unknown, timedOut: boolean): EvidenceCoverageV2UnavailableReason {
  if (timedOut) {
    return "optimizer-timeout";
  }
  if (error instanceof EvidenceCoverageV2AdapterError) {
    if (error.code === "identity-mismatch") return "optimizer-assessment-stale-identity";
    if (error.code === "unknown-citation") return "optimizer-citation-unknown";
    if (error.code === "unsupported-adapter") return "optimizer-adapter-unsupported";
    return "optimizer-assessment-malformed";
  }
  if (error instanceof Error && error.name === "AbortError") {
    return "optimizer-cancelled";
  }
  return "optimizer-execution-failed";
}

function boundedTimeout(value: number | undefined): number {
  const parsed = value ?? EVIDENCE_COVERAGE_V2_PROVIDER_TIMEOUT_MS;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 120_000) {
    throw new ReviewError("invalid-request", "Evidence Coverage v2 timeout must be between 1 and 120000 milliseconds.");
  }
  return parsed;
}

async function providerResult(
  provider: EvidenceCoverageV2Provider,
  context: EvidenceCoverageV2BindingContext,
  signal: AbortSignal,
): Promise<EvidenceCoverageV2AssessmentEnvelope | undefined> {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason : new DOMException("The provider was cancelled.", "AbortError");
  }
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason instanceof Error
      ? signal.reason : new DOMException("The provider was cancelled.", "AbortError"));
    signal.addEventListener("abort", aborted, { once: true });
    Promise.resolve(provider(context, signal)).then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", aborted));
  });
}

export async function readEvidenceCoverageV2(
  store: ReviewStore,
  review: ValidatedReview,
  onDiagnostic?: EvidenceCoverageV2ComputeOptions["onDiagnostic"],
): Promise<EvidenceCoverageV2Projection> {
  const projection = await storedProjection(store, review, onDiagnostic);
  await assertCurrent(store, review);
  return projection;
}

export async function computeEvidenceCoverageV2(
  store: ReviewStore,
  review: ValidatedReview,
  provider: EvidenceCoverageV2Provider | undefined,
  options: EvidenceCoverageV2ComputeOptions = {},
): Promise<EvidenceCoverageV2Projection> {
  const context = evidenceCoverageV2ContextFor(review);
  const timeout = AbortSignal.timeout(boundedTimeout(options.timeoutMs));
  const combined = options.signal === undefined
    ? timeout : AbortSignal.any([options.signal, timeout]);
  let projection: EvidenceCoverageV2Projection;
  if (provider === undefined) {
    projection = unavailableEvidenceCoverageV2("optimizer-assessment-missing");
    options.onDiagnostic?.(projection.reason);
  } else {
    try {
      const assessment = await providerResult(provider, context, combined);
      projection = assessment === undefined
        ? unavailableEvidenceCoverageV2("optimizer-assessment-missing")
        : evaluateEvidenceCoverageV2(assessment, context);
      if (projection.status === "unavailable") {
        options.onDiagnostic?.(projection.reason);
      }
    } catch (error) {
      if (options.signal?.aborted === true) {
        options.onDiagnostic?.("optimizer-cancelled");
        throw options.signal.reason instanceof Error
          ? options.signal.reason : new DOMException("The provider was cancelled.", "AbortError");
      }
      const reason = unavailableReason(error, timeout.aborted);
      options.onDiagnostic?.(reason);
      projection = unavailableEvidenceCoverageV2(reason);
    }
  }
  await assertCurrent(store, review);
  try {
    await persistProjection(store, review, projection);
  } catch {
    options.onDiagnostic?.("optimizer-execution-failed");
    return unavailableEvidenceCoverageV2("optimizer-execution-failed");
  }
  await assertCurrent(store, review);
  return projection;
}
