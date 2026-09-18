import { basename } from "node:path";
import { hashText, type AuthorizedSourceComparison, type IntakeOutput } from "@context-overflow/core";
import type {
  PrimarySourceResolverPort,
  PrimarySourceResolverInput,
} from "@context-overflow/review";

function referencedPaths(input: PrimarySourceResolverInput): string[] {
  const values = [...input.frames, ...input.messages].flatMap((text) =>
    [...text.matchAll(/([A-Za-z0-9_.\\/-]+\.[A-Za-z0-9]+)(?::\d+|\(\d+)/g)]
      .map((match) => match[1])
      .filter((value): value is string => value !== undefined));
  return [...new Set(values)];
}

export function createConfiguredSourceResolver(
  intake: IntakeOutput,
  comparisons: readonly AuthorizedSourceComparison[] = [],
): PrimarySourceResolverPort {
  return {
    id: "configured-source-resolver",
    version: "configured-source-resolver-v1",
    async resolve(input, signal) {
      signal.throwIfAborted();
      const references = referencedPaths(input);
      const candidates = intake.sources.filter(({ artifact }) =>
        references.some((reference) =>
          basename(reference.replaceAll("\\", "/")).toLowerCase()
            === basename(artifact.name.replaceAll("\\", "/")).toLowerCase()));
      if (candidates.length !== 1) return null;
      const artifact = candidates[0]!.artifact;
      const comparison = comparisons.find(({ captured, current }) =>
        captured.sourceId === artifact.id || current.sourceId === artifact.id);
      const revisionStatus = comparison?.status === "equal" ? "compatible"
        : comparison?.status === "mismatch" ? "incompatible"
          : comparison === undefined ? "unknown" : "unverifiable";
      const symbol = input.frames.flatMap((frame) => {
        const match = /\bat\s+([A-Za-z_$][\w$]*)\s*\(/.exec(frame);
        return match?.[1] === undefined ? [] : [match[1]];
      })[0] ?? null;
      return {
        failureId: input.failureId,
        candidates: 1,
        sourcePath: artifact.name,
        symbol,
        range: null,
        sourceHash: artifact.hash,
        revisionStatus,
        readable: true,
        inspectable: true,
        resolutionComplete: revisionStatus === "compatible",
        diagnosticEvidenceIds: input.diagnosticEvidenceIds,
        authorizationScopeDigest: hashText(JSON.stringify(
          intake.sources.map(({ artifact: source }) => ({ id: source.id, hash: source.hash })),
        )),
      };
    },
  };
}
