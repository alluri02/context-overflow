import { basename } from "node:path";
import { hashText, type IntakeOutput } from "@context-overflow/core";
import type { DependencyResolverPort } from "@context-overflow/review";

const IMPORT = /(?:from\s+|require\()\s*["']([^"']+)["']/g;

export function createConfiguredDependencyResolver(
  intake: IntakeOutput,
): DependencyResolverPort {
  return {
    id: "configured-dependency-resolver",
    version: "configured-dependency-resolver-v1",
    async resolve(input, signal) {
      signal.throwIfAborted();
      const relevant = new Set<string>();
      for (const primary of input.primarySources) {
        const source = intake.sources.find(({ artifact }) =>
          basename(artifact.name).toLowerCase() === basename(primary.sourcePath).toLowerCase());
        if (source === undefined) continue;
        for (const match of source.artifact.content.matchAll(IMPORT)) {
          const dependency = match[1];
          if (dependency !== undefined && dependency.startsWith(".")) relevant.add(dependency);
        }
      }
      const resolved = [...relevant].filter((dependency) => {
        const stem = basename(dependency).replace(/\.[^.]+$/, "").toLowerCase();
        return intake.sources.some(({ artifact }) =>
          basename(artifact.name).replace(/\.[^.]+$/, "").toLowerCase() === stem);
      });
      const missing = [...relevant].filter((dependency) => !resolved.includes(dependency));
      return {
        availability: missing.length > 0 ? "noncritical-missing" : "available",
        relevantDependencies: [...relevant],
        resolvedDependencies: resolved,
        missingNoncriticalDependencies: missing,
        missingCriticalDependencies: [],
        authorizationScopeDigest: hashText(JSON.stringify(
          intake.sources.map(({ artifact }) => ({ id: artifact.id, hash: artifact.hash })),
        )),
      };
    },
  };
}
