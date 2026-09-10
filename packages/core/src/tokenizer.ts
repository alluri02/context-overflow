import { z } from "zod";
import { DescriptionSchema, TextSchema } from "./source.js";

const descriptorFields = {
  name: DescriptionSchema,
  version: DescriptionSchema,
  modelFamily: DescriptionSchema,
};

export const TokenizerDescriptorSchema = z.discriminatedUnion("method", [
  z.strictObject({
    ...descriptorFields,
    method: z.literal("estimate"),
    limitations: z.array(DescriptionSchema).min(1),
  }),
  z.strictObject({
    ...descriptorFields,
    method: z.literal("exact"),
    limitations: z.array(DescriptionSchema),
  }),
]);

export const TokenCountSchema = z.strictObject({
  count: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  tokenizer: TokenizerDescriptorSchema,
});

export const TokenChangeSchema = z.strictObject({
  before: TokenCountSchema,
  after: TokenCountSchema,
  delta: z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
}).superRefine((change, context) => {
  if (JSON.stringify(change.before.tokenizer) !== JSON.stringify(change.after.tokenizer)) {
    context.addIssue({
      code: "custom",
      path: ["after", "tokenizer"],
      message: "Before and after counts must use the same tokenizer descriptor.",
    });
  }
  if (change.delta !== change.after.count - change.before.count) {
    context.addIssue({
      code: "custom",
      path: ["delta"],
      message: "Token delta must equal after.count - before.count; negative values indicate reduction.",
    });
  }
});

export type TokenizerDescriptor = z.infer<typeof TokenizerDescriptorSchema>;
export type TokenCount = z.infer<typeof TokenCountSchema>;
export type TokenChange = z.infer<typeof TokenChangeSchema>;

export interface Tokenizer {
  readonly descriptor: TokenizerDescriptor;
  countTokens(content: string): number;
}

export const utf8EstimateTokenizer: Tokenizer = {
  descriptor: {
    name: "utf8-bytes-div-4",
    version: "1",
    modelFamily: "unspecified",
    method: "estimate",
    limitations: [
      "Ceiling of UTF-8 byte length divided by four; not a model tokenizer or measured model usage.",
      "May overcount or undercount, especially for Unicode, code, and short text; excludes chat framing and tools.",
    ],
  },
  countTokens(content) {
    return Math.ceil(Buffer.byteLength(TextSchema.parse(content), "utf8") / 4);
  },
};

export function countTokens(content: string, tokenizer: Tokenizer): TokenCount {
  TextSchema.parse(content);
  const descriptor = TokenizerDescriptorSchema.parse(tokenizer.descriptor);
  return TokenCountSchema.parse({
    count: tokenizer.countTokens(content),
    tokenizer: descriptor,
  });
}
