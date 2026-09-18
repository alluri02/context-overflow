import {
  EvidenceCoverageGateV2Schema,
  EvidenceCoverageV2ReportSchema,
  HashSchema,
  RetrievalHandleSchema,
  createEvidenceCoverageGateV2,
  decodeUtf8,
  hashBytes,
  hashText,
  type EvidenceCoverageV2Identity,
  type PipelineAssessment,
} from "@context-overflow/core";
import { isDeepStrictEqual } from "node:util";
import type { ValidatedPreparation } from "@context-overflow/reducer";
import type { ReviewStore } from "@context-overflow/retrieval";
import { z } from "zod";
import { ReviewError } from "../contracts.js";
import { calculatePipelineEvidenceCoverageV2 } from "./coordinator.js";
import {
  EvidenceCoverageDeliveryProjectionSchema,
  createEvidenceCoverageDeliveryProjection,
} from "./delivery.js";
import type { EvidenceCoverageV2Ports } from "./ports.js";
import { BUILT_IN_RUN_IDENTITY_PROVIDERS } from "./run-identity/index.js";

const ProviderPolicyVersionSchema = z.strictObject({
  id: z.string().min(1).max(128),
  version: z.string().min(1).max(128),
});

const EvidenceCoverageRecordBodySchema = z.strictObject({
  schemaVersion: z.literal(2),
  assessmentDigest: HashSchema,
  caseHandle: RetrievalHandleSchema,
  preparedTextHash: HashSchema,
  preparationRevision: z.number().int().positive(),
  preparationDigest: HashSchema,
  providerPolicyVersions: z.array(ProviderPolicyVersionSchema).max(32)
    .refine(
      (versions) => new Set(versions.map(({ id }) => id)).size === versions.length,
      "Evidence Coverage provider policy IDs must be unique.",
    ),
  result: EvidenceCoverageV2ReportSchema,
  gate: EvidenceCoverageGateV2Schema,
  deliveryProjection: EvidenceCoverageDeliveryProjectionSchema,
  deliveryDigest: HashSchema,
});

export const EvidenceCoverageRecordSchema = z.strictObject({
  body: EvidenceCoverageRecordBodySchema,
  digest: HashSchema,
}).superRefine((record, context) => {
  if (hashText(JSON.stringify(record.body)) !== record.digest) {
    context.addIssue({
      code: "custom",
      path: ["digest"],
      message: "Evidence Coverage sidecar digest does not match its immutable body.",
    });
  }
  if (record.body.gate.reportDigest !== record.body.result.reportDigest) {
    context.addIssue({
      code: "custom",
      path: ["gate", "reportDigest"],
      message: "Evidence Coverage gate must bind the exact report digest.",
    });
  }
  if (!isDeepStrictEqual(
    record.body.gate,
    createEvidenceCoverageGateV2(
      record.body.result,
      record.body.gate.requestedAction,
    ),
  )) {
    context.addIssue({
      code: "custom",
      path: ["gate"],
      message: "Evidence Coverage gate does not match the bound report.",
    });
  }
  if (hashText(JSON.stringify(record.body.deliveryProjection))
    !== record.body.deliveryDigest) {
    context.addIssue({
      code: "custom",
      path: ["deliveryDigest"],
      message: "Evidence Coverage delivery digest does not match the bound projection.",
    });
  }
});
export type EvidenceCoverageRecord = z.infer<typeof EvidenceCoverageRecordSchema>;

export async function evidenceCoverageIdentityFor(
  store: ReviewStore,
  preparation: ValidatedPreparation,
): Promise<EvidenceCoverageV2Identity> {
  const head = await store.readJournal("preparation", preparation.caseHandle);
  if (head === null || head.digest === null || head.revision < 1) {
    throw new ReviewError(
      "invalid-review",
      "A persisted validated preparation epoch is required for Evidence Coverage v2.",
    );
  }
  return {
    caseHandle: preparation.caseHandle,
    packageId: preparation.document.context.id,
    packageDigest: hashText(JSON.stringify(preparation.document)),
    payloadDigest: hashText(preparation.document.context.preparedText),
    preparationRevision: head.revision,
    preparationDigest: head.digest,
  };
}

function providerPolicyVersions(ports: EvidenceCoverageV2Ports | undefined) {
  return [
    { id: "evidence-fact-providers", version: "v2" },
    { id: "evidence-coverage-profiles", version: "v2" },
    ...(ports?.runIdentityProviders ?? BUILT_IN_RUN_IDENTITY_PROVIDERS)
      .map(({ id, version }) => ({ id, version })),
    ...(ports?.primarySourceResolver === undefined ? [] : [{
      id: ports.primarySourceResolver.id,
      version: ports.primarySourceResolver.version,
    }]),
    ...(ports?.dependencyResolver === undefined ? [] : [{
      id: ports.dependencyResolver.id,
      version: ports.dependencyResolver.version,
    }]),
    ...(ports?.retrievalCapability === undefined ? [] : [{
      id: ports.retrievalCapability.id,
      version: ports.retrievalCapability.version,
    }]),
  ];
}

export async function createEvidenceCoverageRecord(input: {
  readonly store: ReviewStore;
  readonly assessment: PipelineAssessment;
  readonly preparation: ValidatedPreparation;
  readonly ports?: EvidenceCoverageV2Ports;
  readonly signal?: AbortSignal;
}): Promise<EvidenceCoverageRecord> {
  const identity = await evidenceCoverageIdentityFor(input.store, input.preparation);
  const result = await calculatePipelineEvidenceCoverageV2({
    assessment: input.assessment,
    preparation: input.preparation,
    identity,
    ...(input.ports === undefined ? {} : { ports: input.ports }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  if (result.status === "unavailable") {
    throw new ReviewError(
      "invalid-review",
      "Evidence Coverage v2 could not be calculated. Re-prepare through the current pipeline.",
    );
  }
  const deliveryProjection = createEvidenceCoverageDeliveryProjection(
    result,
    input.assessment.body.projection.text,
  );
  const body = EvidenceCoverageRecordBodySchema.parse({
    schemaVersion: 2,
    assessmentDigest: input.assessment.digest,
    caseHandle: input.preparation.caseHandle,
    preparedTextHash: identity.payloadDigest,
    preparationRevision: identity.preparationRevision,
    preparationDigest: identity.preparationDigest,
    providerPolicyVersions: providerPolicyVersions(input.ports),
    result,
    gate: createEvidenceCoverageGateV2(
      result,
      result.workflow === "bug-fix" ? "write" : "read",
    ),
    deliveryProjection,
    deliveryDigest: hashText(JSON.stringify(deliveryProjection)),
  });
  return EvidenceCoverageRecordSchema.parse({
    body,
    digest: hashText(JSON.stringify(body)),
  });
}

export async function putEvidenceCoverageRecord(
  store: ReviewStore,
  record: EvidenceCoverageRecord,
): Promise<string> {
  const parsed = EvidenceCoverageRecordSchema.parse(record);
  const bytes = Buffer.from(JSON.stringify(parsed), "utf8");
  const handle = await store.putBlob(bytes);
  if (!RetrievalHandleSchema.safeParse(handle).success) {
    throw new ReviewError("invalid-review", "The content store returned an invalid sidecar handle.");
  }
  return handle;
}

export async function getEvidenceCoverageRecord(
  store: ReviewStore,
  handle: string,
): Promise<EvidenceCoverageRecord> {
  const bytes = await store.getBlob(handle);
  if (`blob:${hashBytes(bytes)}` !== handle) {
    throw new ReviewError("invalid-review", "The stored Evidence Coverage sidecar is tampered.");
  }
  let value: unknown;
  try {
    value = JSON.parse(decodeUtf8(bytes));
  } catch (error) {
    throw new ReviewError(
      "invalid-review",
      "The stored Evidence Coverage sidecar is not complete JSON.",
      { cause: error },
    );
  }
  const parsed = EvidenceCoverageRecordSchema.safeParse(value);
  if (!parsed.success) {
    throw new ReviewError(
      "invalid-review",
      "The stored Evidence Coverage sidecar has an invalid schema.",
      { cause: parsed.error },
    );
  }
  return parsed.data;
}
