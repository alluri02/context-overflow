import { CapabilityPolicySchema, type CapabilityPolicy } from "./capability-policy.js";

/**
 * Port of the user-owned source's curated-default-1 entries, notes and context limits,
 * re-ranked in curated-default-2 so OpenAI models lead every category they belong to.
 * This is an opinionated, versioned editorial judgement
 * by the source project's maintainers, not a measurement, vendor claim, or
 * vendor guarantee. Category membership is task fit, not model quality.
 * No latency or vendor-quoted price claim is encoded or measured here.
 * `costPerMillionTokens` is an editorial estimate approximated from public
 * pricing for a comparable real-world tier/generation, not a live, exact, or
 * vendor-quoted rate for this specific (sometimes hypothetical) model ID.
 * Unlisted models remain available for explicit choice, not inferred advice.
 * Availability must still be supplied by the caller; this is not a catalog.
 */
export const defaultCapabilityPolicy: CapabilityPolicy = CapabilityPolicySchema.parse({
  version: "curated-default-2",
  entries: [
    {
      modelId: "claude-haiku-4.5", categories: ["fast"], metadataConfidence: "reliable",
      preferenceRank: 20, contextWindowTokens: 128000, costPerMillionTokens: 0.8,
      note: "Small Claude tier; well matched to short, bounded authoring tasks.",
    },
    {
      modelId: "gpt-5.4-mini", categories: ["fast", "tool-suitable"], metadataConfidence: "reliable",
      preferenceRank: 11, contextWindowTokens: 128000, costPerMillionTokens: 0.5,
      note: "Small GPT tier that also handles structured, mechanical transforms; the preferred `fast` model as the organization's first-party OpenAI choice, while gpt-5.3-codex keeps the `tool-suitable` lead.",
    },
    {
      modelId: "gpt-5-mini", categories: ["fast"], metadataConfidence: "reliable",
      preferenceRank: 12, contextWindowTokens: 32000, costPerMillionTokens: 0.5,
      note: "Small GPT tier for bounded routine work.",
    },
    {
      modelId: "mai-code-1.1-flash", categories: ["fast", "tool-suitable"], metadataConfidence: "reliable",
      preferenceRank: 40, contextWindowTokens: 32000, costPerMillionTokens: 0.6,
      note: "Code-oriented small model; bounded edits and mechanical transforms.",
    },
    {
      modelId: "gemini-3.8-flash", categories: ["fast", "large-context"], metadataConfidence: "reliable",
      preferenceRank: 50, contextWindowTokens: 1000000, costPerMillionTokens: 0.5,
      note: "Flash tier for bounded routine work; also curated for large-context requests given its million-token window.",
    },
    {
      modelId: "gemini-3.7-flash", categories: ["fast"], metadataConfidence: "reliable",
      preferenceRank: 60, contextWindowTokens: 1000000, costPerMillionTokens: 0.45,
    },
    {
      modelId: "gemini-3.6-flash", categories: ["fast"], metadataConfidence: "reliable",
      preferenceRank: 70, contextWindowTokens: 1000000, costPerMillionTokens: 0.4,
    },
    {
      modelId: "gemini-3.5-flash", categories: ["fast"], metadataConfidence: "reliable",
      preferenceRank: 80, contextWindowTokens: 1000000, costPerMillionTokens: 0.35,
    },
    {
      modelId: "gpt-5.6-luna", categories: ["fast"], metadataConfidence: "reliable",
      preferenceRank: 14, contextWindowTokens: 128000, costPerMillionTokens: 0.7,
      note: "Also usable as the optional bounded semantic adviser.",
    },
    {
      modelId: "gpt-5.3-codex", categories: ["tool-suitable"], metadataConfidence: "reliable",
      preferenceRank: 10, contextWindowTokens: 128000, costPerMillionTokens: 2,
      note: "Codex-family model aimed at precise, code-shaped operations.",
    },
    // Capability is never a substitute for human review of consequential work.
    {
      modelId: "gpt-6-astra", categories: ["deeper-reasoning"], metadataConfidence: "reliable",
      preferenceRank: 10, contextWindowTokens: 256000, costPerMillionTokens: 12,
      note: "Ranked first as the organization's preferred first-party OpenAI model.",
    },
    {
      modelId: "claude-opus-5", categories: ["deeper-reasoning"], metadataConfidence: "reliable",
      preferenceRank: 20, contextWindowTokens: 200000, costPerMillionTokens: 18,
    },
    {
      modelId: "claude-opus-4.8", categories: ["deeper-reasoning"], metadataConfidence: "reliable",
      preferenceRank: 30, contextWindowTokens: 200000, costPerMillionTokens: 16,
    },
    {
      modelId: "gpt-5.6-sol", categories: ["deeper-reasoning"], metadataConfidence: "reliable",
      preferenceRank: 12, contextWindowTokens: 256000, costPerMillionTokens: 10,
    },
    {
      modelId: "claude-opus-4.7", categories: ["deeper-reasoning"], metadataConfidence: "reliable",
      preferenceRank: 50, contextWindowTokens: 200000, costPerMillionTokens: 15,
    },
    {
      modelId: "claude-sonnet-5", categories: ["deeper-reasoning"], metadataConfidence: "reliable",
      preferenceRank: 60, contextWindowTokens: 200000, costPerMillionTokens: 6,
    },
    {
      modelId: "gpt-5.5", categories: ["deeper-reasoning"], metadataConfidence: "reliable",
      preferenceRank: 14, contextWindowTokens: 128000, costPerMillionTokens: 8,
    },
    {
      modelId: "grok-4.6", categories: ["deeper-reasoning"], metadataConfidence: "reliable",
      preferenceRank: 80, contextWindowTokens: 128000, costPerMillionTokens: 7,
    },
  ],
});