import type { WorkflowLabel } from "@context-overflow/core";

export interface WorkflowRule {
  readonly id: string;
  readonly label: WorkflowLabel;
  readonly weight: number;
  readonly pattern: RegExp;
  readonly source: "task" | "source";
  readonly explicit?: boolean;
}

export const WORKFLOW_RULES: readonly WorkflowRule[] = Object.freeze([
  { id: "explicit_ci_outcome", label: "ci_failure", weight: 8, source: "task", explicit: true, pattern: /\b(?:fix|repair|debug|diagnose|investigate|resolve)\b[^.!?\n]{0,120}\b(?:ci|pipeline|workflow|job|check|runner|build)\b/i },
  { id: "make_automation_green", label: "ci_failure", weight: 8, source: "task", explicit: true, pattern: /\b(?:make|get|keep)\b[^.!?\n]{0,80}\b(?:build|checks?|pipeline|workflow)\b[^.!?\n]{0,40}\b(?:green|pass|passing)\b/i },
  { id: "ci_only_failure", label: "ci_failure", weight: 8, source: "task", explicit: true, pattern: /\b(?:works?|passes?)\b[^.!?\n]{0,40}\blocally\b[^.!?\n]{0,40}\b(?:fails?|breaks?)\b[^.!?\n]{0,40}\b(?:ci|pipeline|workflow)\b/i },
  { id: "explicit_product_behavior", label: "bug_fix", weight: 8, source: "task", explicit: true, pattern: /\b(?:fix|correct|repair|resolve|investigate|explain)\b[^.!?\n]{0,100}\b(?:bug|defect|regression|crash|incorrect|wrong|broken|behavior|behaviour|production|customer|user)\b/i },
  { id: "product_expected_actual", label: "bug_fix", weight: 7, source: "task", explicit: true, pattern: /\b(?:users?|customers?|the api|the application|the app)\b[^.!?\n]{0,100}\b(?:receive|returns?|shows?|gets?|does)\b[^.!?\n]{0,80}\b(?:wrong|unexpected|duplicate|incorrect|500|error)\b/i },
  { id: "ci_provider_with_failure", label: "ci_failure", weight: 6, source: "source", pattern: /\b(?:github actions?|azure pipelines?|jenkins|buildkite|circleci|gitlab ci|teamcity|travis ci|codebuild)\b[^\n]{0,100}\b(?:fail(?:ed|ure|s)?|error|red|broken|unsuccessful)\b/i },
  { id: "workflow_file_target", label: "ci_failure", weight: 6, source: "source", pattern: /(?:^|[\s`"'(])(?:\.github[\\/]workflows[\\/][^\s`"')]+|azure-pipelines\.ya?ml|\.gitlab-ci\.ya?ml|Jenkinsfile|\.circleci[\\/]config\.yml|buildkite\.ya?ml|\.travis\.yml)(?:$|[\s`"')])/im },
  { id: "ci_run_metadata", label: "ci_failure", weight: 6, source: "source", pattern: /\b(?:ci run|run id|job id|workflow run|runner version|agent name|matrix build|merge queue)\b.{0,100}\b(?:fail(?:ed|ure|s)?|error|exit code|unsuccessful)\b/i },
  { id: "ci_terminal_signature", label: "ci_failure", weight: 4, source: "source", pattern: /(?:process completed with exit code|job failed:\s*exit code|finished:\s*failure|build failed|##\[error\])/i },
  { id: "ci_phase_structure", label: "ci_failure", weight: 3, source: "source", pattern: /\b(?:checking out|install(?:ing)? dependencies|uploading artifacts|downloading artifacts|runner|job|step)\b/i },
  { id: "product_expected_actual_source", label: "bug_fix", weight: 7, source: "source", pattern: /\b(?:expected behavior|expected result|actual behavior|actual result)\b|\b(?:expected|received):/i },
  { id: "production_or_customer_context", label: "bug_fix", weight: 6, source: "source", pattern: /\b(?:production|customer|user(?:s)?|browser|endpoint|api response|data loss|duplicate charge)\b/i },
  { id: "product_reproduction", label: "bug_fix", weight: 6, source: "source", pattern: /\bsteps to reproduce\b|\bwhen I\b|\bonly happens when\b|\breproduc(?:e|ible|tion)\b/i },
  { id: "runtime_stack_without_ci", label: "bug_fix", weight: 2, source: "source", pattern: /(?:^|\n)\s*(?:at\s+\S+\([^\n]*:\d+(?::\d+)?\)|File "[^"]+", line \d+|Traceback \(most recent call last\):)/i },
]);

export const WORKFLOW_LIMITS = Object.freeze({
  maxSources: 32,
  maxFeatures: 64,
  fallbackConfidence: 0.5,
  explicitConfidence: 0.94,
  scoreConfidenceFloor: 0.6,
});