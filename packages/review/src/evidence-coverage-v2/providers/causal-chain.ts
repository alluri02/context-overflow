import type { EvidenceCoverageFactProvider } from "../provider-registry.js";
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

export const causalChainFactProvider = Object.freeze({
  id: "causal_chain",
  derive(context) {
    let supportedLinkCount = 0;
    // A bug fix is made in the code a failure names. For a failure with no recorded cause,
    // supplying that code is what lets the symptom be traced to it.
    const bugFix = context.input.envelope.routing.kind === "bug-fix";
    const supplied = bugFix ? suppliedNames(context) : new Set<string>();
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
      if (bugFix && status !== "satisfied") {
        const files = implicatedFiles(material.failure.frames);
        const present = files.filter((file) => supplied.has(basenameOf(file)));
        const symptom = accessibleSignals.some(({ kind }) => kind === "assertion-symptom");
        const frameEvidence = accessibleEvidence(context, material.failure, ["stack-frame"]);
        const upgraded = files.length === 0 || present.length === 0 || frameEvidence.length === 0 ? status
          : present.length === files.length && symptom ? "satisfied" : "partial";
        if (upgraded !== status) {
          if (upgraded === "satisfied") supportedLinkCount += 1;
          status = upgraded;
          reason = upgraded === "satisfied" ? "implicated-source-supplied" : "implicated-source-partially-supplied";
          evidenceIds.push(...frameEvidence.filter((id) => !evidenceIds.includes(id)));
        }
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
