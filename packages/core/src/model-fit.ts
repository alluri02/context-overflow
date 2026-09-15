import { z } from "zod";

export const ModelFitFactsSchema = z.strictObject({
  method: z.literal("model-fit-facts-v1"),
  exactOperation: z.boolean(), boundedRoutine: z.boolean(), reasoningIntensive: z.boolean(),
  eligibleModelIds: z.array(z.string().min(1)).max(0),
  automaticRouting: z.literal(false),
});
export type ModelFitFacts = z.infer<typeof ModelFitFactsSchema>;

export function deriveModelFitFacts(request: string): ModelFitFacts {
  const exactOperation = /\b(extract|convert|format|parse|validate|sort|dedupe|count)\b[\s\S]*\b(ids?|json|csv|yaml|lines?|timestamps?|paths?)\b/i.test(request)
    && !/\b(explain|debug|diagnos|why|investigat)\w*/i.test(request);
  const boundedRoutine = /\b(return only|output only|as json|as csv|single function|just the code)\b/i.test(request)
    && /\b(this file|this function|this snippet|following)\b/i.test(request);
  const indicators = [
    /\b(depends on|across (?:multiple )?(?:services|systems|modules))\b/i,
    /\b(competing hypotheses|alternative explanations|could be caused by|either .* or)\b/i,
    /\b(trade-?off|simultaneously|must satisfy both|competing constraints)\b/i,
    /\b(architecture|scalability|consistency|availability|maintainability)\b/i,
  ].filter((pattern) => pattern.test(request)).length;
  return ModelFitFactsSchema.parse({ method: "model-fit-facts-v1", exactOperation, boundedRoutine,
    reasoningIntensive: indicators >= 2, eligibleModelIds: [], automaticRouting: false });
}