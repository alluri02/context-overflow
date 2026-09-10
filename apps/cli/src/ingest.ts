import type { Readable } from "node:stream";
import { parseArgs } from "node:util";
import {
  INTAKE_LIMITS,
  IdentifierSchema,
  IntakeOutputSchema,
  IntakeRequestSchema,
  IntentSchema,
  TextSchema,
  countTokens,
  createArtifact,
  utf8EstimateTokenizer,
} from "@context-overflow/core";
import type { IntakeOutput, Intent } from "@context-overflow/core";
import { classifyArtifact, classifyIntent } from "@context-overflow/classifiers";
import { InputError, loadSources, validateSources } from "./input.js";
import type { InputSource } from "./input.js";

export interface IngestArguments {
  readonly sources: readonly InputSource[];
  readonly request: string | null;
  readonly intent?: Intent;
}

export function parseIngestArguments(args: string[]): IngestArguments {
  const { values, tokens } = parseArgs({
    args,
    options: {
      "source-id": { type: "string", multiple: true },
      text: { type: "string", multiple: true },
      request: { type: "string" },
      intent: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
    tokens: true,
  });
  for (const name of ["request", "intent"]) {
    if (tokens.filter((token) => token.kind === "option" && token.name === name).length > 1) {
      throw new InputError("invalid-input", `Provide --${name} only once; task context must not be ambiguous.`);
    }
  }
  const request = IntakeRequestSchema.nullable().parse(values.request ?? null);
  const intent = values.intent === undefined ? undefined : IntentSchema.parse(values.intent);
  const sources: InputSource[] = [];
  let id: string | undefined;
  for (const token of tokens) {
    if (token.kind === "option" && token.name === "source-id") {
      if (id !== undefined) {
        throw new InputError("invalid-input", `Source "${id}" has no input. Put a file, -, or --text <text> after each --source-id.`);
      }
      id = IdentifierSchema.parse(token.value);
    } else if (token.kind === "positional" || (token.kind === "option" && token.name === "text")) {
      if (id === undefined) {
        throw new InputError("invalid-input", "Missing --source-id <id> before an input. Each file, -, or --text requires its own ID.");
      }
      const value = TextSchema.parse(token.value);
      sources.push(token.kind === "option"
        ? { kind: "text", id, content: value }
        : value === "-" ? { kind: "stdin", id } : { kind: "file", id, path: value });
      id = undefined;
      if (sources.length > INTAKE_LIMITS.maxSources) {
        throw new InputError("source-count-limit", "The source count exceeds the limit of 32.");
      }
    }
  }
  if (id !== undefined) {
    throw new InputError("invalid-input", `Source "${id}" has no input. Put a file, -, or --text <text> after each --source-id.`);
  }
  validateSources(sources);
  return { sources, request, ...(intent === undefined ? {} : { intent }) };
}

export async function ingest(arguments_: IngestArguments, stdin: Readable = process.stdin): Promise<IntakeOutput> {
  const intent = classifyIntent(arguments_.request, arguments_.intent);
  const inputs = await loadSources(arguments_.sources, stdin);
  const sources = inputs.map((input) => {
    const classification = classifyArtifact(input.content);
    return {
      artifact: createArtifact({ ...input, type: classification.type }),
      classification,
      tokenCount: countTokens(input.content, utf8EstimateTokenizer),
    };
  });
  return IntakeOutputSchema.parse({ schemaVersion: 1, request: arguments_.request, intent, sources });
}
