import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
import type { MaterialFailure } from "../failure-set.js";
import type { PipelineEvidenceCoverageAdapterContext } from "../pipeline-adapter.js";
import { accessibleEvidence, provenanceForRecords, record, unique } from "./support.js";

// Frames inside installed dependencies are not code the user can supply or change.
const DEPENDENCY_PATH = /(?:^|[\\/])(?:node_modules|site-packages|dist-packages|vendor|\.venv|venv|hostedtoolcache|\.gradle|\.m2)(?:[\\/]|$)/i;
const FRAME_PATH = /([A-Za-z0-9_.\\/@-]+\.[A-Za-z0-9]+)(?::\d+|\(\d+|", line \d+)/;

function normalized(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
}

function basenameOf(path: string): string {
  const value = normalized(path);
  return value.slice(value.lastIndexOf("/") + 1);
}

// Project code files named by a failure's stack frames.
function implicatedFiles(frames: readonly string[]): string[] {
  return unique(frames.flatMap((frame) => {
    const path = FRAME_PATH.exec(frame)?.[1];
    return path === undefined || DEPENDENCY_PATH.test(path) ? [] : [normalized(path)];
  }));
}

function suppliedNames(context: PipelineEvidenceCoverageAdapterContext): Set<string> {
  const names = new Set<string>();
  for (const { artifact } of context.input.intake.sources) {
    const metadataPath = artifact.metadata.path;
    for (const value of [artifact.name, typeof metadataPath === "string" ? metadataPath : ""]) {
      if (value.length > 0) names.add(basenameOf(value));
    }
  }
  return names;
}

/**
 * A bug fix is made in the code a failure names. For a failure with no recorded cause, a
 * failed assertion or a typed exception whose stack frames point into supplied project code
 * can be traced to that code: "satisfied" when every named project file is supplied,
 * "partial" when only some are, and null when this rule does not apply.
 */
export function suppliedSourceCause(
  context: PipelineEvidenceCoverageAdapterContext,
  material: MaterialFailure,
): { status: "satisfied" | "partial"; evidenceIds: string[] } | null {
  if (context.input.envelope.routing.kind !== "bug-fix") return null;
  const files = implicatedFiles(material.failure.frames);
  if (files.length === 0) return null;
  const supplied = suppliedNames(context);
  const present = files.filter((file) => supplied.has(basenameOf(file)));
  const frameEvidence = accessibleEvidence(context, material.failure, ["stack-frame"]);
  if (present.length === 0 || frameEvidence.length === 0) return null;
  const accessible = new Set(material.accessibleEvidenceIds);
  const assertion = material.failure.causalSignals.some(({ kind, evidenceIds }) =>
    kind === "assertion-symptom" && evidenceIds.some((id) => accessible.has(id)));
  const typed = accessibleEvidence(context, material.failure, ["exception-type"]).length > 0;
  return {
    status: present.length === files.length && (assertion || typed) ? "satisfied" : "partial",
    evidenceIds: frameEvidence,
  };
}

export const causalChainFactProvider = Object.freeze({
  id: "causal_chain",
  derive(context) {
    let supportedLinkCount = 0;
    const failures = context.failureSet.failures.map((material) => {
      const accessible = new Set(material.accessibleEvidenceIds);
      const signals = material.failure.causalSignals.map((signal) => ({
        ...signal,
        accessibleEvidenceIds: signal.evidenceIds.filter((id) => accessible.has(id)),
      }));
      const completeSignals = signals.filter((signal) =>
        signal.accessibleEvidenceIds.length === signal.evidenceIds.length);
      const accessibleSignals = signals.filter((signal) =>
        signal.accessibleEvidenceIds.length > 0);
      const fullSignals = signals.filter(({ kind }) => kind !== "assertion-symptom");
      const completeFullSignals = completeSignals.filter(({ kind }) => kind !== "assertion-symptom");
      const evidenceIds = unique(accessibleSignals.flatMap((signal) => signal.accessibleEvidenceIds));
      supportedLinkCount += completeFullSignals.length;
      let status: "satisfied" | "partial" | "absent" = fullSignals.length > 0
        ? completeFullSignals.length === fullSignals.length ? "satisfied"
          : accessibleSignals.length > 0 ? "partial" : "absent"
        : accessibleSignals.some(({ kind }) => kind === "assertion-symptom")
          ? "partial" : "absent";
      let reason = status === "satisfied"
        ? "causal-links-accessible"
        : status === "partial" ? "causal-links-partially-accessible" : "causal-link-unavailable";
      const source = status === "satisfied" ? null : suppliedSourceCause(context, material);
      if (source !== null && (source.status === "satisfied" || status === "absent")) {
        if (source.status === "satisfied") supportedLinkCount += 1;
        status = source.status;
        reason = source.status === "satisfied" ? "implicated-source-supplied" : "implicated-source-partially-supplied";
        evidenceIds.push(...source.evidenceIds.filter((id) => !evidenceIds.includes(id)));
      }
      return record(material, status, evidenceIds, [reason]);
    });
    return {
      failures,
      supportedLinkCount,
      provenanceIds: provenanceForRecords(context, failures),
    };
  },
} satisfies EvidenceCoverageFactProvider);
