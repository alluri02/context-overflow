import type { Readable } from "node:stream";
import { IntakeOutputSchema, countTokens, createArtifact, utf8EstimateTokenizer } from "@context-overflow/core";
import type { IntakeOutput, Intent } from "@context-overflow/core";
import { classifyArtifact, classifyIntent } from "@context-overflow/classifiers";
import { loadSources } from "./input.js";
import type { InputReadOptions, InputSource } from "./input.js";

export { InputError, loadSources, readSource, validateSources } from "./input.js";
export type { InputReadOptions, InputSource } from "./input.js";
export { LocalFileScope, ScopeError, isWithin } from "./scope.js";

export interface IngestArguments {
  readonly sources: readonly InputSource[];
  readonly request: string | null;
  readonly intent?: Intent;
}

export async function ingest(arguments_: IngestArguments, stdin: Readable = process.stdin, options: InputReadOptions = {}): Promise<IntakeOutput> {
  options.signal?.throwIfAborted();
  const intent = classifyIntent(arguments_.request, arguments_.intent);
  const inputs = await loadSources(arguments_.sources, stdin, options);
  const sources = inputs.map((input) => {
    options.signal?.throwIfAborted();
    const classification = classifyArtifact(input.content);
    return {
      artifact: createArtifact({ ...input, type: classification.type }),
      classification,
      tokenCount: countTokens(input.content, utf8EstimateTokenizer),
    };
  });
  return IntakeOutputSchema.parse({ schemaVersion: 1, request: arguments_.request, intent, sources });
}
