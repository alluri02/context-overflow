import assert from "node:assert/strict";
import test from "node:test";
import { decideEvidenceCoverageV2 } from "@context-overflow/core/evidence-coverage-v2";
import { coverageAssessmentForContext } from "./evidence-coverage-v2-helpers.ts";

const context = {
  identity: {
    caseHandle: `blob:sha256:${"0".repeat(64)}`,
    packageId: "package",
    packageDigest: `sha256:${"1".repeat(64)}`,
    payloadDigest: `sha256:${"2".repeat(64)}`,
    preparationRevision: 1,
    preparationDigest: `sha256:${"3".repeat(64)}`,
  },
  evidenceSet: {
    totalOccurrenceCount: 1,
    evaluatedOccurrenceCount: 1,
    digest: `sha256:${"4".repeat(64)}`,
    exemplarEvidenceIds: ["evidence:source:0:5:error-message"],
    truncated: false,
  },
  request: {
    id: "request-classification",
    kind: "request-classification" as const,
    requestDigest: `sha256:${"5".repeat(64)}`,
    classification: {
      method: "explicit-override" as const,
      status: "explicit" as const,
      intent: "diagnose" as const,
      candidates: ["diagnose" as const],
      reason: "Explicit test classification.",
    },
    requestedOutcome: "ci-diagnosis" as const,
  },
  evidenceOccurrences: [{
    evidenceId: "evidence:source:0:5:error-message",
    sourceId: "source",
    range: { utf16: { start: 0, end: 5 }, utf8: { start: 0, end: 5 } },
    category: "error-message" as const,
    hash: `sha256:${"6".repeat(64)}`,
    visible: true,
    retrievalHandle: `blob:sha256:${"7".repeat(64)}`,
  }],
};

test("combined failures use all, some, and none aggregation", () => {
  for (const [statuses, expected] of [
    [["satisfied", "satisfied"], "satisfied"],
    [["satisfied", "absent"], "partial"],
    [["absent", "absent"], "absent"],
  ] as const) {
    const assessment = structuredClone(coverageAssessmentForContext(context, "ci-failure"));
    const template = assessment.facts.observedFailure.failures[0]!;
    assessment.facts.observedFailure.failures = statuses.map((status, index) => ({
      ...template,
      failureId: `failure:${index + 1}`,
      status,
      evidenceIds: status === "absent" ? [] : template.evidenceIds,
    }));
    const report = decideEvidenceCoverageV2(assessment);
    assert.equal(
      report.parameters.find(({ id }) => id === "observed_failure")?.status,
      expected,
    );
  }
});
