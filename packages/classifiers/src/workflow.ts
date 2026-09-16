import {
  IdentifierSchema,
  TextSchema,
  BinaryWorkflowClassificationSchema,
  WorkflowFeatureSchema,
  workflowInputBinding,
} from "@context-overflow/core";
import type {
  BinaryWorkflowClassification,
  WorkflowClassificationInput,
  WorkflowFeature,
  WorkflowSourceInput,
} from "@context-overflow/core";
import { WORKFLOW_LIMITS, WORKFLOW_RULES, type WorkflowRule } from "./workflow-rules.js";

interface Match {
  readonly rule: WorkflowRule;
  readonly source: "task" | "source";
  readonly sourceId: string | null;
  readonly text: string;
}

function normalized(value: string): string {
  return TextSchema.parse(value)
    .replace(/^\ufeff/, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r\n?/g, "\n");
}

function taskMatches(request: string | null): Match[] {
  if (request === null) return [];
  const view = normalized(request);
  return WORKFLOW_RULES.flatMap((rule) => {
    if (rule.source !== "task" || !rule.pattern.test(view)) return [];
    return [{ rule, source: "task" as const, sourceId: null, text: request }];
  });
}

function sourceMatches(sources: readonly WorkflowSourceInput[]): Match[] {
  return sources.flatMap((source) => {
    const view = normalized(source.content);
    return WORKFLOW_RULES.flatMap((rule) => {
      if (rule.source !== "source" || !rule.pattern.test(view)) return [];
      return [{ rule, source: "source" as const, sourceId: source.id, text: source.content }];
    });
  });
}

function featureFor(match: Match): WorkflowFeature {
  const citation = match.source === "task"
    ? { kind: "task" as const, sourceId: null, range: null }
    : { kind: "source" as const, sourceId: IdentifierSchema.parse(match.sourceId), range: {
      utf16: { start: 0, end: match.text.length },
      utf8: { start: 0, end: Buffer.byteLength(match.text, "utf8") },
    } };
  return WorkflowFeatureSchema.parse({
    id: match.rule.id,
    source: match.source,
    contribution: match.rule.label === "ci_failure" ? match.rule.weight : match.rule.weight,
    citation,
  });
}

function uniqueMatches(matches: readonly Match[]): Match[] {
  const seen = new Set<string>();
  const result: Match[] = [];
  for (const match of matches) {
    const key = `${match.source}:${match.rule.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(match);
    if (result.length === WORKFLOW_LIMITS.maxFeatures) break;
  }
  return result;
}

function score(matches: readonly Match[], label: "ci_failure" | "bug_fix"): number {
  return matches.reduce((total, match) => total + (match.rule.label === label ? match.rule.weight : 0), 0);
}

function explicitTaskLabel(matches: readonly Match[]): "ci_failure" | "bug_fix" | null {
  const explicit = matches.filter((match) => match.rule.explicit);
  const labels = new Set(explicit.map((match) => match.rule.label));
  return labels.size === 1 ? explicit[0]?.rule.label ?? null : null;
}

function reasonFor(label: "ci_failure" | "bug_fix", decisionType: BinaryWorkflowClassification["decisionType"], ambiguous: boolean, matches: readonly Match[]): string {
  const names = matches.filter((match) => match.rule.label === label).map((match) => match.rule.id).slice(0, 3);
  if (decisionType === "explicit-rule") return `The task explicitly requests ${label === "ci_failure" ? "repairing an automated CI workflow" : "correcting product or runtime behavior"} (${names.join(", ")}).`;
  if (ambiguous) return `Inconclusive; conservative ${label === "ci_failure" ? "CI" : "bug-fix"} fallback.`;
  return `The strongest supported evidence favors ${label === "ci_failure" ? "an automated CI failure" : "a product or runtime bug"} (${names.join(", ") || "no decisive feature"}).`;
}

export function classifyWorkflow(input: WorkflowClassificationInput): BinaryWorkflowClassification {
  if (input.sources.length > WORKFLOW_LIMITS.maxSources) throw new Error("Workflow classification supports at most 32 sources.");
  const request = input.request === null ? null : TextSchema.parse(input.request);
  const sources = input.sources.map((source) => ({ ...source, id: IdentifierSchema.parse(source.id), content: TextSchema.parse(source.content) }));
  const matches = uniqueMatches([...taskMatches(request), ...sourceMatches(sources)]);
  const ciScore = score(matches, "ci_failure");
  const bugFixScore = score(matches, "bug_fix");
  const explicit = explicitTaskLabel(matches);
  const ciProvenance = matches.some((match) => match.rule.label === "ci_failure" && match.source === "source"
    && ["ci_provider_with_failure", "workflow_file_target", "ci_run_metadata", "ci_terminal_signature"].includes(match.rule.id));
  const scoreLabel = ciScore >= 7 && ciScore > bugFixScore + 2
    ? "ci_failure"
    : bugFixScore >= 6 && bugFixScore > ciScore + 1 ? "bug_fix" : null;
  const label = explicit ?? scoreLabel ?? (ciProvenance ? "ci_failure" : "bug_fix");
  const ambiguous = explicit === null && scoreLabel === null;
  const decisionType = explicit !== null ? "explicit-rule" : scoreLabel !== null ? "score" : "fallback";
  const confidence = decisionType === "explicit-rule"
    ? WORKFLOW_LIMITS.explicitConfidence
    : decisionType === "fallback" ? WORKFLOW_LIMITS.fallbackConfidence
      : Math.min(0.89, Math.max(WORKFLOW_LIMITS.scoreConfidenceFloor, 0.6 + Math.min(0.29, Math.abs(ciScore - bugFixScore) / 100)));
  return BinaryWorkflowClassificationSchema.parse({
    schemaVersion: 1,
    classifierVersion: "binary-workflow-rules-v1",
    label,
    confidence,
    decisionType,
    ciScore,
    bugFixScore,
    matchedFeatures: matches.map(featureFor),
    ambiguous,
    reason: reasonFor(label, decisionType, ambiguous, matches),
    inputBinding: workflowInputBinding({ request, sources }),
  });
}

export type WorkflowClassifier = (
  input: WorkflowClassificationInput,
) => BinaryWorkflowClassification;
