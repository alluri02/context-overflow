/**
 * Deterministic port of the user-owned token-compression-for-longer-prompts
 * MF-01/02/03, instruction-text, and routine-task-classes domain rules.
 * Positive MF-01/02 evidence must be instructions; vetoes read the whole
 * request. MF-03 deliberately reads the whole request, including evidence.
 */

const NUMBERED_SOURCE_LINE = /^\s*\d{2,}(?:\s{2,}|\s*[|:]\s).*$/gm;
const INDENTED_CODE_LINE = /^[ \t]{2,}\S.*$/gm;

/** Remove pasted blocks, numbered listings, and indented source lines. */
export function instructionText(prompt: string): string {
  // A line scan avoids quadratic backtracking on hostile, unclosed fences.
  // An unterminated fence extends through the end of the request.
  const kept: string[] = [];
  let inFence = false;
  for (const line of prompt.split("\n")) {
    if (line.trimStart().startsWith("```")) {
      inFence = !inFence;
      kept.push("");
      continue;
    }
    kept.push(inFence ? "" : line);
  }
  return kept.join("\n")
    .replace(NUMBERED_SOURCE_LINE, "")
    .replace(INDENTED_CODE_LINE, "")
    .replace(/\n{3,}/g, "\n\n");
}

const OPERATION_VERB_PATTERN =
  /\b(extract|convert|reformat|format|sort|dedupe|de-duplicate|deduplicate|parse|validate|split|join|rename|merge|pretty-print|pretty print|filter|replace|tabulate|enumerate|count)(?:s|es|ed|d|ing)?\b/i;
const TARGET_NOUN_PATTERN =
  /\b(ids?|uuids?|guids?|emails?|email addresses|urls?|links?|json|csv|yaml|xml|lines?|timestamps?|dates?|phone numbers?|ip addresses?|key-value pairs?|columns?|rows?|file paths?|hashes?|hex values?)\b/i;
const SEMANTIC_MARKER_PATTERN =
  /\b(explain|why|analyz(?:e|es|ing|is)|debug|diagnos(?:e|es|ing|is)|investigat(?:e|es|ing|ion)|figure out|root cause|assess|evaluat(?:e|es|ing|ion)|recommend|troubleshoot|interpret|reason(?:ing)? about|what'?s causing|what is causing|what does this mean|tell me if|is (?:this|it|that) (?:correct|right|valid)|does (?:this|it|that) look (?:right|correct|ok|okay))\b/i;
const SENTENCE_SPLIT_PATTERN = /(?<=[.!?])\s+|\n+/;

const OUTPUT_REQUIREMENT_PATTERN =
  /\b(return only|output only|respond with only|just output|only output|as json|in json|as a json|as csv|as a table|in a table|bullet list|one sentence|a single function|no more than \d+ words|no more than \d+ lines|single paragraph|just the code|only the code|code only|just the function)\b/i;
const SCOPE_MARKER_PATTERN =
  /\b(this file|this function|this snippet|the following snippet|the function below|this method|this class|the file below|this script|this config)\b/i;
const EVIDENCE_PHRASE_PATTERN =
  /\b(here is the complete|here's the complete|full contents|complete contents)\b/i;
const RISK_MARKER_PATTERN =
  /\b(concurrent|concurrency|race condition|thread-safe|thread safe|mutex|deadlock|atomicity|async ordering|data race|authoriz\w*|permission|access control|privilege|role-based|security boundary|\bacl\b|\brbac\b|credential|who can access|authenticat\w*)\b/i;
const UNRESOLVED_DEPENDENCY_PATTERN =
  /\b(assuming|not sure if|depends on|waiting on|\btbd\b|unclear whether|need to confirm|pending|to be determined|haven'?t decided|still deciding)\b/i;

/**
 * Membership is by named task, never prompt length or output length.
 * Risk markers and unresolved dependencies still veto every class.
 * Retain the source's written rationale for why a wrong result is cheap to
 * detect and discard; these are editorial classes, not capability measures.
 */
const ROUTINE_TASK_CLASSES = [
  {
    id: "commit-message",
    pattern: /\b(commit message|commit msg|conventional commit|message for (?:this|the|my) commit)\b/i,
    rationale: "The developer reads the message before committing, and a poor message is corrected without touching code.",
  },
  {
    id: "pull-request-description",
    pattern: /\b(pr description|pr body|pr title|pull[- ]request (?:description|body|title)|description for (?:this|the) (?:pr|pull request))\b/i,
    rationale: "Pull request prose is reviewed before publication and changes no code.",
  },
  {
    id: "changelog-entry",
    pattern: /\b(changelog (?:entry|line|item)|release notes?(?: entry| line| item)?|whatsnew entry)\b/i,
    rationale: "A release-note line is edited in place and does not affect program behaviour.",
  },
  {
    id: "doc-comment",
    pattern: /\b(docstring|jsdoc|tsdoc|javadoc|xml doc comment|doc comment|documentation comment|header comment)\b/i,
    rationale: "Comment text sits beside the code it describes, so an inaccurate comment is visible at review time.",
  },
  {
    id: "symbol-rename",
    pattern: /\brename\s+(?:this\s+|the\s+|that\s+|a\s+)?(?:variable|function|method|class|symbol|field|property|parameter|constant|file|module)\b/i,
    rationale: "A rename is mechanical, compiler-checked, and trivially reversible.",
  },
  {
    id: "naming-suggestion",
    pattern: /\b(better name|suggest (?:a |some )?names?|naming suggestions?|what should i (?:call|name) (?:this|it))\b/i,
    rationale: "A proposed name is accepted or rejected outright before anything changes.",
  },
  {
    id: "regex-authoring",
    pattern: /\b(?:write|create|build|give me|generate|produce)\b[^.\n]{0,40}\b(regular expression|regex|glob pattern)\b/i,
    rationale: "A pattern is testable against the supplied examples immediately.",
  },
  {
    id: "scaffold-boilerplate",
    pattern: /\b(boilerplate|scaffold|starter (?:file|template)|stub (?:file|function|class|method)|licen[cs]e header|gitignore|editorconfig)\b/i,
    rationale: "Conventional scaffolding is compared against a known template at review time.",
  },
  {
    id: "unit-test-for-supplied-code",
    pattern: /\b(?:unit )?tests?(?: cases?)? for (?:this|the following|the supplied|the above|the below)\b/i,
    rationale: "The test either passes against the supplied code or it does not; the result is self-checking.",
  },
] as const;

// Each independent category contributes at most 1 (strong) or 0.5 (weak).
// Repetition, and matching both strengths in one category, cannot inflate it.
const REASONING_CATEGORIES: readonly (readonly [RegExp, RegExp])[] = [
  [
    /\b(across (?:multiple )?(?:services|systems|modules)|integration between|multiple (?:services|systems|modules)|spans (?:multiple )?(?:services|systems|modules|teams))\b/i,
    /\b(depends on|interacts with)\b/i,
  ],
  [
    /\b(could be caused by|not sure if it'?s|competing (?:hypothes[ei]s|explanations?)|alternative explanations?|might be (?:caused by|due to)|could be (?:due to|because of))\b/i,
    /\beither\b.*\bor\b/i,
  ],
  [
    /\b(must satisfy both|trade-?off between|competing constraints|must balance)\b/i,
    /\b(while also|simultaneously)\b/i,
  ],
  [
    /\b(consistency vs\.?|availability vs\.?|design decision|long-term maintainability|design trade-?off|architectural trade-?off)\b/i,
    /\b(architecture|architectural|scalability)\b/i,
  ],
];

export function classifyTaskFit(prompt: string): {
  exactOperation: boolean;
  boundedRoutine: boolean;
  reasoningIntensive: boolean;
  reasoningConfidence: number;
} {
  const instructions = instructionText(prompt);
  const exactOperation = !SEMANTIC_MARKER_PATTERN.test(prompt)
    && instructions.split(SENTENCE_SPLIT_PATTERN).some((sentence) =>
      OPERATION_VERB_PATTERN.test(sentence) && TARGET_NOUN_PATTERN.test(sentence));
  const boundedRoutine = !RISK_MARKER_PATTERN.test(prompt)
    && !UNRESOLVED_DEPENDENCY_PATTERN.test(prompt)
    && (ROUTINE_TASK_CLASSES.some(({ pattern }) => pattern.test(instructions))
      || (OUTPUT_REQUIREMENT_PATTERN.test(instructions)
        && SCOPE_MARKER_PATTERN.test(instructions)
        && (prompt.includes("```") || EVIDENCE_PHRASE_PATTERN.test(prompt))));
  const reasoningConfidence = REASONING_CATEGORIES.reduce(
    (sum, [strong, weak]) => sum + (strong.test(prompt) ? 1 : weak.test(prompt) ? 0.5 : 0),
    0,
  );
  // Complexity is deliberately NOT a routine veto: preserve genuine conflicts.
  return { exactOperation, boundedRoutine, reasoningIntensive: reasoningConfidence >= 2, reasoningConfidence };
}