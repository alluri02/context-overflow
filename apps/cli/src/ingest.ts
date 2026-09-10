import { parseArgs } from "node:util";
import {
  INTAKE_LIMITS,
  IdentifierSchema,
  IntakeRequestSchema,
  IntentSchema,
  TextSchema,
} from "@context-overflow/core";
import { InputError, validateSources } from "./input.js";
import type { InputSource } from "./input.js";
import type { IngestArguments } from "@context-overflow/intake";
export { ingest } from "@context-overflow/intake";
export type { IngestArguments } from "@context-overflow/intake";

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
