import { isDeepStrictEqual } from "node:util";
import {
  compareEvidenceSufficiencyV2, countTokens, createPipelineFeatureSnapshot, createSufficiencyV2Pair,
  evaluateEvidenceGate, hashBytes, hashText, scoreDeveloperWorkflowEvidence, utf8EstimateTokenizer,
} from "@context-overflow/core";
import type { ScoringProfile } from "@context-overflow/core";
import type { Readiness } from "@context-overflow/core";
import { ingest } from "@context-overflow/intake";
import { IntegrityError, loadPreparedContext, planReduction, prepareContext, retrieveContent } from "@context-overflow/reducer";
import type { ValidatedPreparation } from "@context-overflow/reducer";
import type { ContentStore } from "@context-overflow/retrieval";
import { FixtureReportSchema } from "./contracts.js";
import type { FixtureReport, Gate } from "./contracts.js";
import { FIXTURE_VERSION } from "./fixtures.js";
import type { SyntheticFixture } from "./fixtures.js";
import { oracleFor } from "./oracles.js";
import { oracleRange } from "./occurrences.js";
import { RESPONSE_INSTRUCTIONS } from "./protocol.js";

export interface PreparedFixture {
  readonly fixture: SyntheticFixture;
  readonly preparation: ValidatedPreparation;
  readonly originalText: string;
  readonly preparedText: string;
  readonly report: FixtureReport;
}

function scoringProfileFor(fixture: SyntheticFixture): ScoringProfile {
  if (fixture.id === "unit-mismatch" || fixture.id === "integration-refused") return "test-failure";
  if (fixture.id === "runtime-uninitialized") return "runtime-exception";
  if (fixture.id === "build-module") return "build-ci-failure";
  if (fixture.id === "service-config") return "operational-incident";
  if (fixture.id === "issue-code-return") return "implementation-request";
  return "runtime-exception";
}

export async function prepareFixture(fixture: SyntheticFixture, store: ContentStore): Promise<PreparedFixture> {
  const request = `${fixture.question}\n\n${RESPONSE_INSTRUCTIONS}`;
  const intake = await ingest({
    request, intent: "diagnose",
    sources: fixture.sources.map((source) => ({ kind: "text", id: source.id, content: source.text })),
  });
  const preparation = await prepareContext(intake, store);
  const { document, root, caseHandle } = preparation;
  // Reuse the actual before-count renderer; do not make a text-only baseline.
  const plan = planReduction(root.intake, root.options);
  const originalText = plan.originalText;
  const preparedText = document.context.preparedText;
  const oracle = oracleFor(fixture.id);
  const failures: string[] = [];
  const output = Buffer.from(preparedText);
  let provenanceChecked = 0;
  let provenanceExact = 0;
  for (const [position, span] of document.context.evidenceManifest.entries()) {
    provenanceChecked += 1;
    const text = fixture.sources.find((source) => source.id === span.artifactId)?.text;
    const coverage = document.evidenceCoverage[position];
    if (text === undefined || coverage === undefined) continue;
    const exact = Buffer.from(text).subarray(span.range.utf8.start, span.range.utf8.end);
    const stored = await store.getBlob(coverage.storage.handle);
    const storedExact = Buffer.from(stored).subarray(coverage.storage.range.utf8.start, coverage.storage.range.utf8.end);
    if (text.slice(span.range.utf16.start, span.range.utf16.end) === span.content
      && Buffer.byteLength(text.slice(0, span.range.utf16.start)) === span.range.utf8.start
      && Buffer.byteLength(text.slice(0, span.range.utf16.end)) === span.range.utf8.end
      && exact.equals(Buffer.from(span.content)) && hashBytes(exact) === span.hash && exact.equals(storedExact)
      && (coverage.outputRange === null || output.subarray(coverage.outputRange.utf8.start, coverage.outputRange.utf8.end).equals(exact))) {
      provenanceExact += 1;
    }
  }
  const assertions = oracle.evidence.map((expected) => {
    const { start, end, text } = oracleRange(fixture, expected);
    const range = {
      utf16: { start, end },
      utf8: { start: Buffer.byteLength(text.slice(0, start)), end: Buffer.byteLength(text.slice(0, end)) },
    };
    const position = document.context.evidenceManifest.findIndex((span) =>
      span.artifactId === expected.sourceId && span.category === expected.category
      && span.range.utf16.start <= start && span.range.utf16.end >= end);
    const span = document.context.evidenceManifest[position];
    const coverage = document.evidenceCoverage[position];
    const visible = document.mappings.some((mapping) => mapping.kind === "retained"
      && mapping.source.artifactId === expected.sourceId
      && mapping.source.range.utf16.start <= start && mapping.source.range.utf16.end >= end);
    return {
      sourceId: expected.sourceId, range, hash: hashText(expected.quote), found: position !== -1,
      provenance: span !== undefined && coverage !== undefined
        && coverage.storage.range.utf8.start <= range.utf8.start && coverage.storage.range.utf8.end >= range.utf8.end
        && span.content === text.slice(span.range.utf16.start, span.range.utf16.end),
      requiredVisible: expected.visible, visible,
    };
  });
  let sourceBytes = 0;
  let reconstructedBytes = 0;
  let omissionCount = 0;
  let exactOmissions = 0;
  for (const source of fixture.sources) {
    const original = Buffer.from(source.text);
    sourceBytes += original.byteLength;
    let offset = 0;
    const reconstructed: Uint8Array[] = [];
    for (const mapping of document.mappings.filter((item) => item.source.artifactId === source.id)) {
      if (mapping.source.range.utf8.start !== offset
        || mapping.source.range.utf8.start !== Buffer.byteLength(source.text.slice(0, mapping.source.range.utf16.start))
        || mapping.source.range.utf8.end !== Buffer.byteLength(source.text.slice(0, mapping.source.range.utf16.end))) {
        failures.push("Noncontiguous or inconsistent original source ranges.");
      }
      const expected = original.subarray(mapping.source.range.utf8.start, mapping.source.range.utf8.end);
      let actual: Uint8Array;
      if (mapping.kind === "omitted") {
        omissionCount += 1;
        actual = await retrieveContent(store, caseHandle, { handle: mapping.retrievalHandle });
        if (Buffer.from(actual).equals(expected)) exactOmissions += 1;
      } else {
        actual = output.subarray(mapping.outputRange.utf8.start, mapping.outputRange.utf8.end);
      }
      reconstructed.push(actual);
      offset = mapping.source.range.utf8.end;
    }
    const rebuilt = Buffer.concat(reconstructed);
    if (offset === original.byteLength && rebuilt.equals(original)) reconstructedBytes += original.byteLength;
  }
  const before = countTokens(originalText, utf8EstimateTokenizer);
  const after = countTokens(preparedText, utf8EstimateTokenizer);
  if (!isDeepStrictEqual(document.tokenChange, { before, after, delta: after.count - before.count })
    || plan.document.context.preparedText !== preparedText || plan.document.caseHandle !== caseHandle) {
    failures.push("The measured complete payloads differ from the canonical core renderer/counts.");
  }
  let integrity: Gate["integrity"] = "validated";
  let readiness: Readiness = document.context.readiness;
  if (fixture.fault === "tampered-package") {
    const tampered: ContentStore = {
      putBlob: (bytes) => store.putBlob(bytes), getBlob: (handle) => store.getBlob(handle),
      putPackage: (handle, bytes) => store.putPackage(handle, bytes),
      getPackage: async (handle) => {
        const bytes = await store.getPackage(handle);
        const changed = JSON.parse(Buffer.from(bytes).toString("utf8"));
        changed.context.preparedText += "\nInjected synthetic mutation.";
        return Buffer.from(JSON.stringify(changed));
      },
    };
    integrity = "unexpected-acceptance";
    try {
      await loadPreparedContext(tampered, caseHandle);
    } catch (error) {
      if (!(error instanceof IntegrityError)) throw error;
      integrity = "rejected-as-expected";
    }
    readiness = { status: "blocked", reasons: ["The deliberately tampered synthetic package must never be handed off."] };
    if (integrity === "unexpected-acceptance") failures.push("A tampered payload was silently accepted.");
  }
  const retainedEvidence = assertions.filter((assertion) => assertion.found && assertion.provenance).length;
  const expectedVisibleEvidence = assertions.filter((assertion) => assertion.requiredVisible).length;
  const retainedVisibleEvidence = assertions.filter((assertion) => assertion.requiredVisible && assertion.visible && assertion.found).length;
  const reductionFraction = 1 - after.count / before.count;
  if (retainedEvidence !== assertions.length) failures.push("An independently expected evidence occurrence or provenance was lost.");
  if (retainedVisibleEvidence !== expectedVisibleEvidence) failures.push("Decisive evidence is missing from the actual prepared payload.");
  if (provenanceChecked !== provenanceExact) failures.push("Canonical protected evidence no longer matches exact original/stored/output bytes.");
  if (reconstructedBytes !== sourceBytes) failures.push("Original source reconstruction is not byte-exact.");
  if (exactOmissions !== omissionCount) failures.push("At least one omission did not retrieve exactly.");
  if (readiness.status !== oracle.readiness) failures.push("Readiness disagrees with the independently authored expectation.");
  if (fixture.minimumReduction !== null && reductionFraction < fixture.minimumReduction) failures.push("The declared complete-payload reduction target was not met.");
  const gate: Gate = {
    status: failures.length === 0 ? "passed" : "failed", integrity,
    expectedEvidence: assertions.length, retainedEvidence,
    evidenceRecall: assertions.length === 0 ? null : retainedEvidence / assertions.length,
    expectedVisibleEvidence, retainedVisibleEvidence, provenanceChecked, provenanceExact,
    sourceBytes, reconstructedBytes, omissionCount, exactOmissions, reductionFraction,
    minimumReduction: fixture.minimumReduction, assertions, failures,
  };
  const evidenceGate = evaluateEvidenceGate({
    integrity: integrity === "validated" ? "validated" : "failed", readiness,
    sourceTypes: intake.sources.map(({ artifact }) => artifact.type),
    sources: intake.sources.map(({ artifact }) => ({ id: artifact.id, name: artifact.name, content: artifact.content })),
    evidence: document.context.evidenceManifest,
    estimatedContextTokens: after.count, intent: intake.intent.intent,
    intentStatus: intake.intent.status,
  });
  const fixtureHash = hashText(JSON.stringify(fixture));
  const scoringTarget = {
    subject: fixture.id,
    repository: "synthetic-evaluation",
    revision: fixtureHash,
    runId: FIXTURE_VERSION,
    artifactIds: intake.sources.map(({ artifact }) => artifact.id),
    authoritativePaths: [],
  };
  const rawSnapshot = createPipelineFeatureSnapshot({
    request: intake.request,
    intent: intake.intent.intent,
    intentStatus: intake.intent.status,
    explicitProfile: scoringProfileFor(fixture),
    sources: intake.sources.map(({ artifact }) => artifact),
    integrity: "unvalidated",
    readiness: { status: "unvalidated", reasons: ["Raw synthetic fixture is scored before preparation validation."] },
    requestedAction: "read",
    target: scoringTarget,
  });
  const rawV2 = scoreDeveloperWorkflowEvidence({
    phase: "raw",
    snapshot: rawSnapshot,
    sources: intake.sources.map(({ artifact }) => artifact),
    evidence: plan.document.context.evidenceManifest,
    warnings: plan.document.context.warnings,
  });
  const preparedSnapshot = createPipelineFeatureSnapshot({
    request: intake.request,
    intent: intake.intent.intent,
    intentStatus: intake.intent.status,
    explicitProfile: scoringProfileFor(fixture),
    sources: intake.sources.map(({ artifact }) => artifact),
    integrity: integrity === "validated" ? "validated" : "failed",
    readiness,
    requestedAction: "read",
    target: scoringTarget,
    parentSnapshotHash: rawV2.lineage.sourceSnapshotHash,
  });
  const preparedV2 = scoreDeveloperWorkflowEvidence({
    phase: "prepared",
    snapshot: preparedSnapshot,
    sources: intake.sources.map(({ artifact }) => artifact),
    evidence: document.context.evidenceManifest,
    warnings: document.context.warnings,
  });
  const sufficiencyV2 = createSufficiencyV2Pair(
    rawV2,
    preparedV2,
    compareEvidenceSufficiencyV2(rawV2, preparedV2),
  );
  const report = FixtureReportSchema.parse({
    id: fixture.id, version: FIXTURE_VERSION, family: fixture.family, dataKind: "independently-authored-synthetic",
    fixtureHash, oracleHash: hashText(JSON.stringify(oracle)), questionHash: hashText(request),
    sources: intake.sources.map(({ artifact }) => ({ id: artifact.id, hash: artifact.hash, utf8Bytes: artifact.byteLength })),
    caseHandle,
    original: { handle: await store.putBlob(Buffer.from(originalText)), hash: hashText(originalText), utf8Bytes: Buffer.byteLength(originalText), contextTokens: before },
    prepared: { handle: await store.putBlob(Buffer.from(preparedText)), hash: hashText(preparedText), utf8Bytes: Buffer.byteLength(preparedText), contextTokens: after },
    tokenChange: document.tokenChange, readiness, evidenceGate, sufficiencyV2, gate,
    liveEligible: gate.status === "passed" && readiness.status === "ready" && integrity === "validated",
  });
  return { fixture, preparation, originalText, preparedText, report };
}
