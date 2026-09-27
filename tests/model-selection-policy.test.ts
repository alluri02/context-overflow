import assert from "node:assert/strict";
import test from "node:test";
// Direct build-output imports intentionally avoid the concurrently owned index.
import { classifyTaskFit, instructionText } from "../packages/model-selection/dist/domain/task-fit.js";
import {
  CapabilityPolicySchema, selectTaskModel,
  type CapabilityPolicy, type TaskModelSelectionInput,
} from "../packages/model-selection/dist/domain/capability-policy.js";
import { defaultCapabilityPolicy } from "../packages/model-selection/dist/domain/default-policy.js";

type Entry = CapabilityPolicy["entries"][number];
function entry(modelId: string, categories: Entry["categories"], extra: Partial<Entry> = {}): Entry {
  return { modelId, categories, metadataConfidence: "reliable", ...extra };
}
function policy(...entries: Entry[]): CapabilityPolicy {
  return CapabilityPolicySchema.parse({ version: "test-policy-1", entries });
}
function select(overrides: Partial<TaskModelSelectionInput> = {}) {
  return selectTaskModel({
    prompt: "Write a commit message for this change.", estimatedTokens: 10,
    currentModelId: "current", availableModelIds: ["current", "fast"],
    policy: policy(entry("current", ["deeper-reasoning"], { contextWindowTokens: 1000 }), entry("fast", ["fast"])),
    ...overrides,
  });
}
const complexity = "It spans multiple services and could be caused by either the cache or the token store.";

test("MF-01 source parity: operation/target pairs and inflections", () => {
  for (const prompt of [
    "Extract all UUIDs from these log lines and return one per line.",
    "a regex that extracts the uuids", "Convert CSV to JSON.", "Pretty-print the XML.",
    "Sort rows by timestamps.", "Validate email addresses.", "Deduplicate IDs.",
    "Count file paths.", "Filter the IP addresses.",
  ]) assert.equal(classifyTaskFit(prompt).exactOperation, true, prompt);
  for (const prompt of [
    "", "Fix it.", "Extract meaning.", "Rename the helper. CSV is available.",
    "Rename the helper\nCSV is available.", "The data is JSON.",
    "Review this:\n```js\nvalue.split('json');\n```",
    "Review this:\n096   extract UUIDs\n097 | sort CSV\n098: parse JSON",
    "Review this:\n    Extract UUIDs",
    "Explain why these IDs fail.", "Extract IDs and tell me if it is right.",
    "Extract IDs.\n```\n// explain why this fails\n```",
    "Convert JSON; does this look okay?", "Extract IDs and debug the parser.",
  ]) assert.equal(classifyTaskFit(prompt).exactOperation, false, prompt);
});

test("instructionText preserves source fence, gutter, padding, and year-prose rules", () => {
  const prompt = [
    "2024 was the year we added the retry loop.", "Extract UUIDs.",
    "```js", "sort JSON", "```", "096   split lines", "097 | parse CSV", "098: join rows",
    "    convert YAML", "\t\textract IDs", "Thanks.",
  ].join("\n");
  const instructions = instructionText(prompt);
  assert.match(instructions, /2024 was the year/);
  assert.match(instructions, /Extract UUIDs/);
  assert.match(instructions, /Thanks/);
  assert.doesNotMatch(instructions, /sort JSON|split lines|parse CSV|join rows|convert YAML|extract IDs/);
  assert.equal(instructionText("Keep this.\n```js\nExtract IDs"), "Keep this.\n\n");
  assert.equal(instructionText("```".repeat(40_000)), "");
  assert.equal(instructionText("097 }"), "097 }");
  assert.equal(instructionText("2024 was the year."), "2024 was the year.");
  assert.equal(classifyTaskFit("Extract IDs.\r\n```json\r\n{}\r\n```").exactOperation, true);
});

test("MF-02 source parity: all nine named routine classes need no pasted evidence", () => {
  for (const prompt of [
    "write a commit message for this change", "draft a PR description",
    "add a changelog entry for the retry fix", "add a docstring to the parser",
    "rename the variable tmp to parsedRows", "suggest a better name for this helper",
    "write a regex that matches semver tags", "add a .gitignore for a Node project",
    "write unit tests for the following helper",
    "Write a message for my commit.", "Give me a glob pattern.", "Add a tsdoc comment.",
  ]) assert.equal(classifyTaskFit(prompt).boundedRoutine, true, prompt);
});

test("MF-02 source parity: grounded route needs output, scope, and evidence", () => {
  assert.equal(classifyTaskFit("Return only the function name from this snippet:\n```\nfunction alpha() {}\n```").boundedRoutine, true);
  assert.equal(classifyTaskFit("Return only the name in this file. Here is the complete contents: alpha").boundedRoutine, true);
  for (const prompt of [
    "Fix it.", "Make the tests pass.", "Return only the name in this file.",
    "Read this file:\n```\nalpha\n```", "Return only a name:\n```\nalpha\n```",
    "Review this file.\n```\n// write a commit message\n```",
    "Review this:\n096   write a commit message", "Review this:\n    draft a PR description",
    "Write a changelog.", "Write unit tests for the parser.",
    "Write a regex".replace("a regex", `${"x".repeat(41)} regex`),
  ]) assert.equal(classifyTaskFit(prompt).boundedRoutine, false, prompt);
});

test("MF-02 vetoes source risk and unresolved markers anywhere, including pasted evidence", () => {
  const vetoes = [
    "concurrent", "concurrency", "race condition", "thread-safe", "thread safe", "mutex",
    "deadlock", "atomicity", "async ordering", "data race", "authorization", "permission",
    "access control", "privilege", "role-based", "security boundary", "acl", "rbac",
    "credential", "who can access", "authentication", "assuming", "not sure if", "depends on",
    "waiting on", "tbd", "unclear whether", "need to confirm", "pending", "to be determined",
    "haven't decided", "havent decided", "still deciding",
  ];
  for (const veto of vetoes) {
    assert.equal(classifyTaskFit(`Write a commit message.\n\`\`\`\n${veto}\n\`\`\``).boundedRoutine, false, veto);
    assert.equal(classifyTaskFit(`Return only the name from this snippet:\n\`\`\`\n${veto}\n\`\`\``).boundedRoutine, false, veto);
  }
});

test("MF-03 source confidence is category-capped, whole-request, and thresholded at two", () => {
  const cases: [string, number][] = [
    ["", 0], ["across multiple services", 1], ["depends on", 0.5],
    ["either cache or disk while also writing", 1],
    ["across multiple services; while also reviewing architecture", 2],
    ["interacts with either cache or disk while also considering architecture", 2],
    [complexity, 2], ["must satisfy both; design decision", 2],
    ["design decision; architecture; scalability; long-term maintainability", 1],
    ["across multiple services; depends on; interacts with; across multiple services", 1],
    ["integration between services; competing hypotheses; must balance; consistency vs availability", 4],
    ["Read this:\n```\nmultiple systems; alternative explanations\n```", 2],
    ["either cache\nor disk", 0],
  ];
  for (const [prompt, confidence] of cases) {
    const facts = classifyTaskFit(prompt);
    assert.equal(facts.reasoningConfidence, confidence, prompt);
    assert.equal(facts.reasoningIntensive, confidence >= 2, prompt);
  }
  const ambiguous = classifyTaskFit(`Write a commit message. ${complexity}`);
  assert.equal(ambiguous.boundedRoutine, true, "Complexity does not silence MF-02.");
  assert.equal(ambiguous.reasoningIntensive, true);
});

test("policy validation is versioned, bounded, strict, and rejects duplicate IDs", () => {
  const valid = entry("fast", ["fast"]);
  assert.equal(CapabilityPolicySchema.safeParse({ version: "empty-1", entries: [] }).success, true);
  for (const invalid of [
    { version: "", entries: [] }, { version: " ", entries: [] }, { version: "two words", entries: [] },
    { version: "v".repeat(129), entries: [] }, { version: "v1", entries: [valid, valid] },
    { version: "v1", entries: Array.from({ length: 257 }, (_, i) => ({ ...valid, modelId: `model-${i}` })) },
    { version: "v1", entries: [valid], arbitrary: true },
  ]) assert.equal(CapabilityPolicySchema.safeParse(invalid).success, false);
  for (const extra of [
    { modelId: "" }, { modelId: "x".repeat(257) }, { categories: [] },
    { categories: ["fast", "fast"] }, { categories: ["keep-current"] },
    { categories: ["gather-evidence"] }, { categories: ["invented"] },
    { preferenceRank: -1 }, { preferenceRank: 0.5 }, { preferenceRank: Infinity },
    { contextWindowTokens: -1 }, { contextWindowTokens: 0 }, { contextWindowTokens: 1.5 },
    { maxOutputTokens: -1 }, { maxOutputTokens: 0 }, { maxOutputTokens: NaN },
    { contextWindowTokens: Number.MAX_SAFE_INTEGER + 1 }, { metadataConfidence: "inferred" },
    { note: "x".repeat(513) }, { supportedTools: [""] },
    { allowedAccessPolicies: Array(257).fill("policy") }, { unknownField: true },
  ]) assert.equal(CapabilityPolicySchema.safeParse({ version: "v1", entries: [{ ...valid, ...extra }] }).success, false, JSON.stringify(extra));
  assert.equal(policy({ ...valid, preferenceRank: 0, contextWindowTokens: 1, maxOutputTokens: 1 }).entries.length, 1);
  assert.throws(() => select({ policy: { version: "", entries: [] } }));
  for (const estimatedTokens of [-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => select({ estimatedTokens }));
  }
});

test("only host-available, reliable curated category members receive advice", () => {
  const curated = policy(
    entry("fast", ["fast"]), entry("unknown", ["fast"], { metadataConfidence: "unknown" }),
    entry("wrong-category", ["tool-suitable"]), entry("auto", ["fast"]),
  );
  for (const availableModelIds of [[], ["uncurated"], ["unknown"], ["wrong-category"], ["auto"]]) {
    const result = select({ policy: curated, availableModelIds });
    assert.equal(result.action, "keep-current");
    assert.equal(result.recommendedModelId, null);
    assert.deepEqual(result.eligibleModelIds, []);
  }
  const result = select({ policy: curated, availableModelIds: ["unknown", "fast", "fast", "uncurated"] });
  assert.equal(result.recommendedModelId, "fast");
  assert.deepEqual(result.eligibleModelIds, ["fast"]);
});

test("source rank beats host order, with host ties and unranked entries kept stable", () => {
  const curated = policy(
    entry("unranked-b", ["fast"]), entry("ranked-b", ["fast"], { preferenceRank: 10 }),
    entry("ranked-a", ["fast"], { preferenceRank: 10 }), entry("first", ["fast"], { preferenceRank: 0 }),
    entry("unranked-a", ["fast"]),
  );
  const availableModelIds = ["unranked-a", "ranked-a", "ranked-b", "first", "unranked-b"];
  const result = select({ policy: curated, availableModelIds });
  assert.equal(result.recommendedModelId, "first");
  assert.deepEqual(result.eligibleModelIds, ["first", "ranked-a", "ranked-b", "unranked-a", "unranked-b"]);
  assert.equal(select({ policy: curated, availableModelIds: ["ranked-b", "ranked-a"] }).recommendedModelId, "ranked-b");
  assert.equal(select({ policy: curated, availableModelIds: ["unranked-a", "unranked-b"] }).recommendedModelId, "unranked-a");
});

test("current model is skipped as a replacement, including when ranked first", () => {
  const curated = policy(entry("current", ["fast"], { preferenceRank: 0 }), entry("other", ["fast"], { preferenceRank: 1 }));
  const result = select({ policy: curated, availableModelIds: ["other", "current"] });
  assert.equal(result.recommendedModelId, "other");
  assert.deepEqual(result.eligibleModelIds, ["current", "other"], "Source eligibility includes current; replacement search skips it.");
  assert.deepEqual(result.reasons, [
    "This is a focused, routine task with clear scope, so the suggested model should handle it efficiently.",
  ]);
  const only = select({ policy: curated, availableModelIds: ["current"] });
  assert.equal(only.action, "keep-current");
  assert.deepEqual(only.eligibleModelIds, []);
  assert.match(only.reasons.join(" "), /only eligible/);
});

test("tool and access requirements require positive curated support, not guesses", () => {
  const curated = policy(
    entry("unknown-support", ["fast"]), entry("wrong-support", ["fast"], { supportedTools: ["write"], allowedAccessPolicies: ["public"] }),
    entry("supported", ["fast"], { supportedTools: ["read", "search"], allowedAccessPolicies: ["private"] }),
  );
  const common = { policy: curated, availableModelIds: curated.entries.map(({ modelId }) => modelId) };
  assert.equal(select({ ...common, requiredTools: ["read", "search"], accessPolicy: "private" }).recommendedModelId, "supported");
  assert.equal(select({ ...common, requiredTools: ["missing"] }).action, "keep-current");
  assert.equal(select({ ...common, accessPolicy: "missing" }).action, "keep-current");
  assert.equal(select({ ...common, requiredTools: [] }).recommendedModelId, "unknown-support");
});

test("equal-tier disagreements keep current and expose only the winning-tier eligibility union", () => {
  const curated = policy(entry("fast", ["fast"]), entry("deep", ["deeper-reasoning"]), entry("unused", ["large-context"]));
  const result = select({ prompt: `Write a commit message. ${complexity}`, policy: curated, availableModelIds: ["unused", "fast", "deep"] });
  assert.equal(result.action, "keep-current");
  assert.equal(result.recommendedModelId, null);
  assert.deepEqual(result.eligibleModelIds, ["fast", "deep"]);
  assert.match(result.reasons.join(" "), /same priority/);
  const agreed = select({
    prompt: "Write a regex that extracts UUIDs.",
    policy: policy(entry("shared", ["tool-suitable", "fast"])), availableModelIds: ["shared"],
  });
  assert.equal(agreed.recommendedModelId, "shared");
  assert.deepEqual(agreed.eligibleModelIds, ["shared"]);
  assert.deepEqual(agreed.facts.slice(0, 2).map(({ detected }) => detected), [true, true]);
});

test("MF-04 fires at exactly 70%, requires ceil(estimate * 1.3), and wins priority 10", () => {
  const curated = policy(
    entry("current", ["tool-suitable"], { contextWindowTokens: 500 }),
    entry("fast", ["fast"], { contextWindowTokens: 10000, preferenceRank: 0 }),
    entry("too-small", ["large-context"], { contextWindowTokens: 454, preferenceRank: 0 }),
    entry("large", ["large-context"], { contextWindowTokens: 455, preferenceRank: 10 }),
    entry("larger", ["large-context"], { contextWindowTokens: 1000, preferenceRank: 20 }),
  );
  const common = { policy: curated, availableModelIds: ["too-small", "fast", "large", "larger"] };
  const below = select({ ...common, estimatedTokens: 349 });
  assert.equal(below.facts[3]?.detected, false);
  assert.equal(below.recommendedModelId, "fast");
  const boundary = select({ ...common, estimatedTokens: 350 });
  assert.equal(boundary.currentContextWindowTokens, 500);
  assert.equal(boundary.facts[3]?.detected, true);
  assert.equal(boundary.recommendedModelId, "large");
  assert.deepEqual(boundary.eligibleModelIds, ["large", "larger"]);
  const above = select({ ...common, estimatedTokens: 351 });
  assert.equal(above.recommendedModelId, "larger");
  assert.deepEqual(above.eligibleModelIds, ["larger"]);
  assert.match(above.facts[3]!.reason, /457 context tokens/);
});

test("MF-04 never uses output limits as context and cannot invent unavailable capacity", () => {
  const curated = policy(
    entry("current", ["fast"], { contextWindowTokens: 500 }),
    entry("output-only", ["large-context"], { maxOutputTokens: 10000 }),
    entry("unreliable", ["large-context"], { contextWindowTokens: 10000, metadataConfidence: "unknown" }),
    entry("unavailable", ["large-context"], { contextWindowTokens: 10000 }),
  );
  const result = select({ prompt: "Read this.", estimatedTokens: 350, policy: curated, availableModelIds: ["output-only", "unreliable"] });
  assert.equal(result.action, "keep-current");
  assert.equal(result.facts[3]?.detected, true);
  assert.deepEqual(result.eligibleModelIds, []);
  assert.match(result.reasons.join(" "), /pressure remains unresolved/);
  const onlyCurrent = select({
    prompt: "Read this.", estimatedTokens: 6000, currentModelId: "large", availableModelIds: ["large"],
    policy: policy(entry("large", ["large-context"], { contextWindowTokens: 8000 })),
  });
  assert.equal(onlyCurrent.action, "keep-current");
  assert.equal(onlyCurrent.facts[3]?.detected, true);
});

test("source merge prioritizes actual recommendations and returns one user-facing reason", () => {
  const result = select({ estimatedTokens: 700 });
  assert.equal(result.recommendedModelId, "fast", "A detected MF-04 without advice is not itself a winning tier in the source.");
  assert.deepEqual(result.eligibleModelIds, ["fast"]);
  assert.deepEqual(result.reasons, [
    "This is a focused, routine task with clear scope, so the suggested model should handle it efficiently.",
  ]);
});

test("unknown current capacity is not false pressure or an assertion of safety", () => {
  for (const current of [
    undefined, entry("current", ["fast"]), entry("current", ["fast"], { maxOutputTokens: 1000 }),
    entry("current", ["fast"], { contextWindowTokens: 1000, metadataConfidence: "unknown" }),
  ]) {
    const result = select({
      prompt: "Read this.", estimatedTokens: 1000000,
      policy: policy(...(current ? [current] : []), entry("large", ["large-context"], { contextWindowTokens: 2000000 })),
      availableModelIds: ["large"],
    });
    assert.equal(result.currentContextWindowTokens, null);
    assert.equal(result.facts[3]?.detected, false);
    assert.equal(result.action, "keep-current");
    assert.match(result.reasons.join(" "), /unknown or unreliable/);
    assert.match(result.facts[3]!.reason, /does not establish context safety/);
  }
});

test("auto current identity never produces a concrete recommendation, even if curated", () => {
  const result = select({
    currentModelId: "auto", estimatedTokens: 100000,
    policy: policy(entry("auto", ["fast"], { contextWindowTokens: 1 }), entry("fast", ["fast"])),
    availableModelIds: ["auto", "fast"],
  });
  assert.equal(result.action, "keep-current");
  assert.equal(result.recommendedModelId, null);
  assert.equal(result.currentContextWindowTokens, null);
  assert.deepEqual(result.eligibleModelIds, []);
  assert.match(result.reasons.join(" "), /resolved concrete identity is unknown/);
  assert.deepEqual(result.facts.map(({ id }) => id), ["MF-01", "MF-02", "MF-03", "MF-04"]);
});

test("selection is repeatable, prompt-free in explanations, bounded, and non-mutating", () => {
  const input: TaskModelSelectionInput = {
    prompt: `Write a commit message. PRIVATE_PROMPT_${"x".repeat(10000)}`, estimatedTokens: 0,
    currentModelId: "current", availableModelIds: ["fast", "fast"],
    policy: policy(entry("fast", ["fast"], { note: "PRIVATE_POLICY_NOTE" })),
    requiredTools: [],
  };
  const before = structuredClone(input);
  const first = selectTaskModel(input);
  assert.deepEqual(selectTaskModel(input), first);
  assert.deepEqual(input, before);
  assert.deepEqual(first.facts.map(({ id }) => id), ["MF-01", "MF-02", "MF-03", "MF-04"]);
  assert.equal(first.reasons.length >= 1 && first.reasons.length <= 8, true);
  for (const reason of [...first.reasons, ...first.facts.map(({ reason }) => reason)]) {
    assert.equal(reason.length >= 1 && reason.length <= 512, true);
    assert.doesNotMatch(reason, /PRIVATE_PROMPT|PRIVATE_POLICY_NOTE/);
  }
  first.eligibleModelIds.push("mutated");
  assert.deepEqual(selectTaskModel(input).eligibleModelIds, ["fast"]);
});

test("default policy preserves all 18 source entries and ranks OpenAI models first in each category", () => {
  assert.equal(defaultCapabilityPolicy.version, "curated-default-2");
  assert.deepEqual(defaultCapabilityPolicy.entries.map(({ modelId, categories, preferenceRank, contextWindowTokens }) =>
    [modelId, categories.join(","), preferenceRank, contextWindowTokens]), [
    ["claude-haiku-4.5", "fast", 20, 128000], ["gpt-5.4-mini", "fast,tool-suitable", 11, 128000],
    ["gpt-5-mini", "fast", 12, 32000], ["mai-code-1.1-flash", "fast,tool-suitable", 40, 32000],
    ["gemini-3.8-flash", "fast,large-context", 50, 1000000], ["gemini-3.7-flash", "fast", 60, 1000000],
    ["gemini-3.6-flash", "fast", 70, 1000000], ["gemini-3.5-flash", "fast", 80, 1000000],
    ["gpt-5.6-luna", "fast", 14, 128000], ["gpt-5.3-codex", "tool-suitable", 10, 128000],
    ["gpt-6-astra", "deeper-reasoning", 10, 256000], ["claude-opus-5", "deeper-reasoning", 20, 200000],
    ["claude-opus-4.8", "deeper-reasoning", 30, 200000], ["gpt-5.6-sol", "deeper-reasoning", 12, 256000],
    ["claude-opus-4.7", "deeper-reasoning", 50, 200000], ["claude-sonnet-5", "deeper-reasoning", 60, 200000],
    ["gpt-5.5", "deeper-reasoning", 14, 128000], ["grok-4.6", "deeper-reasoning", 80, 128000],
  ]);
  const openAi = /^gpt-/;
  for (const category of ["fast", "tool-suitable", "deeper-reasoning"] as const) {
    const ranked = defaultCapabilityPolicy.entries
      .filter(({ categories }) => (categories as readonly string[]).includes(category))
      .sort((left, right) => (left.preferenceRank ?? 0) - (right.preferenceRank ?? 0))
      .map(({ modelId }) => modelId);
    const firstOther = ranked.findIndex((id) => !openAi.test(id));
    assert.ok(firstOther === -1 || ranked.slice(firstOther).every((id) => !openAi.test(id)),
      `${category} ranks a non-OpenAI model ahead of an OpenAI model: ${ranked.join(", ")}`);
  }
  assert.equal(defaultCapabilityPolicy.entries.every(({ metadataConfidence }) => metadataConfidence === "reliable"), true);
  const common = { policy: defaultCapabilityPolicy, availableModelIds: defaultCapabilityPolicy.entries.map(({ modelId }) => modelId) };
  assert.equal(select(common).recommendedModelId, "gpt-5.4-mini");
  assert.equal(select({ ...common, prompt: "Extract UUIDs." }).recommendedModelId, "gpt-5.3-codex");
  assert.equal(select({ ...common, prompt: complexity }).recommendedModelId, "gpt-6-astra");
  // From the preferred OpenAI model, the next suggestion is still an OpenAI model.
  assert.equal(select({ ...common, currentModelId: "gpt-5.4-mini" }).recommendedModelId, "gpt-5-mini");
  assert.equal(select({ ...common, prompt: complexity, currentModelId: "gpt-6-astra" }).recommendedModelId, "gpt-5.6-sol");
  assert.equal(select({ ...common, prompt: "Read this.", currentModelId: "gpt-5-mini", estimatedTokens: 22400 }).recommendedModelId, "gemini-3.8-flash");
});