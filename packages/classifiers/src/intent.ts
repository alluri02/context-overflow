import {
  IntakeRequestSchema,
  IntentClassificationSchema,
  IntentSchema,
} from "@context-overflow/core";
import type { Intent, IntentClassification } from "@context-overflow/core";

const rules: Readonly<Record<Intent, RegExp>> = {
  diagnose: /\b(?:diagnose|debug|troubleshoot|root cause)\b|\bwhy\b[^.!?\n]*\b(?:fails?|failed|failing|crashes?|crashed|crashing|broken|hangs?|hanging)\b/i,
  explain: /\bexplain\b|\bwhat does\b[^.!?\n]*\bmean\b|\bhow does\b[^.!?\n]*\bwork\b/i,
  summarize: /\b(?:summarize|summarise|summary|recap|tldr)\b|\btl;dr\b/i,
  review: /\breview\b|\b(?:check|inspect)\b[^.!?\n]*\b(?:correctness|bugs|diff|patch)\b/i,
  implement: /\b(?:implement|fix|add|create|write)\b|\bbuild (?:a|an|the)\b/i,
};

export function classifyIntent(request: string | null, override?: Intent): IntentClassification {
  const text = IntakeRequestSchema.nullable().parse(request);
  if (override !== undefined) {
    const intent = IntentSchema.parse(override);
    return IntentClassificationSchema.parse({
      method: "explicit-override",
      status: "explicit",
      intent,
      candidates: [intent],
      reason: "The caller explicitly selected this intent. Classification does not authorize any action.",
    });
  }
  const candidates = text === null ? [] : IntentSchema.options.filter((intent) => rules[intent].test(text));
  const qualified = text !== null && /\b(?:no|not|never|nothing|neither|nor|without|unless|if|instead of|rather than|cannot)\b|\b(?:don|doesn|didn|can|couldn|won|wouldn|shouldn|mustn|isn|aren|wasn|weren|hasn|haven|hadn|needn)['\u2019]t\b/i.test(text);
  const only = candidates.length === 1 && !qualified ? candidates[0] : undefined;
  return IntentClassificationSchema.parse({
    method: "deterministic-v1",
    status: only ? "inferred" : candidates.length > 0 ? "ambiguous" : "unknown",
    intent: only ?? null,
    candidates,
    reason: text === null
      ? "No separate task request was supplied. Artifact contents are never treated as task instructions."
      : only
        ? "One intent matched English request keywords. This heuristic does not authorize any action."
        : candidates.length === 0
          ? "No supported intent keywords matched the request. Supply an explicit intent if needed."
          : qualified
            ? "The request contains negation or conditions as well as intent keywords. Supply an explicit intent."
            : "Multiple intents matched the request. Supply an explicit intent instead of guessing a primary task.",
  });
}
