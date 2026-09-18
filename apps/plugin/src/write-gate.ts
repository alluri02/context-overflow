import { inspectReceipt, loadReview, readStoredReview } from "@context-overflow/review";
import { loadConfig } from "./config.js";
import { publicError } from "./errors.js";
import { openConfiguredStore } from "./store.js";

const DIRECT_WRITE_TOOLS = new Set([
  "apply_patch",
  "create",
  "edit",
  "write",
  "write_file",
  "delete_file",
  "move_file",
  "rename_file",
  "create_issue",
  "create_pull_request",
  "update_pull_request",
  "reply_to_comment",
  "reply_and_resolve_review_thread",
  "add_pr_review_comment",
  "edit_pr_review_comment",
  "remove_pr_review_comment",
  "save_workflow",
  "save_session_automation",
  "update_code_review_agent",
]);

const SHELL_TOOLS = new Set(["bash", "powershell", "shell", "terminal", "run_command", "execute"]);
const READ_ONLY_TOOLS = new Set([
  "ask_user",
  "clear_widget",
  "discover_widgets",
  "get_changes_overview",
  "get_code_review_agent",
  "get_session",
  "get_session_automation",
  "get_sessions_status",
  "glob",
  "list_agents",
  "list_canvas_capabilities",
  "list_code_review_agents",
  "list_powershell",
  "list_projects",
  "list_resources",
  "list_sessions_and_chats",
  "list_workflows",
  "navigate_to",
  "navigate_to_github_item",
  "open_canvas",
  "read_agent",
  "read_powershell",
  "render_widget",
  "rg",
  "session_store_sql",
  "skill",
  "view",
  "web_fetch",
  "web_search",
]);
const READ_ONLY_CANVAS_ACTIONS = new Set(["read_page", "screenshot_page"]);

const MUTATING_SHELL_PATTERNS = [
  /(?:^|[;&|]\s*|\s)(?:rm|mv|cp|mkdir|rmdir|touch|truncate|dd|chmod|chown|ln)\b/i,
  /\bsed\s+-[^\s]*i\b/i,
  /\bperl\s+-[^\s]*i\b/i,
  /\b(?:set|add|clear)-content\b/i,
  /\bout-file\b/i,
  /\b(?:new|remove|move|copy|rename)-item\b/i,
  /\b(?:git)\s+(?:add|commit|push|merge|rebase|cherry-pick|revert|reset|clean|restore|checkout|switch)\b/i,
  /\bgh\s+(?:pr|issue)\s+(?:create|edit|close|reopen|merge|comment|review)\b/i,
  /\bgh\s+api\b[\s\S]*?(?:-X|--method)\s*(?:POST|PUT|PATCH|DELETE)\b/i,
  /\b(?:curl(?:\.exe)?|invoke-webrequest|invoke-restmethod|iwr|irm)\b[\s\S]*?\/api\/(?:decision|evidence)(?:[/?#\s'"]|$)/i,
  /\bcurl(?:\.exe)?\b[\s\S]*?(?:(?:-X\s*|--request(?:\s+|=))["']?(?:POST|PUT|PATCH|DELETE)\b|(?:--data(?:-ascii|-binary|-raw|-urlencode)?|--form|--upload-file)(?:\s+|=)|(?:^|\s)-(?:d|F|T)(?:\s*|=))/i,
  /\b(?:invoke-webrequest|invoke-restmethod|iwr|irm)\b[\s\S]*?-method(?:\s+|=|:)["']?(?:POST|PUT|PATCH|DELETE)\b/i,
  /\b(?:npm|pnpm|yarn)\s+(?:install|add|remove|uninstall|publish|version)\b/i,
  /\bdotnet\s+format\b/i,
  /(?:^|[\s;|&])(?:\d*|\*)>>(?!&)/,
  /(?:^|[\s;|&])(?:\d*|\*)>(?![>&])/,
  /(?:^|[\s;|&])tee(?:\s|$)/i,
];

const READ_ONLY_SHELL_PATTERNS = [
  /^\s*git(?:\s+--no-pager)?\s+(?:status|diff|log|show|rev-parse|ls-files)(?:\s+[^;&|><`$()]*)?\s*$/i,
  /^\s*git\s+remote\s+-v\s*$/i,
  /^\s*(?:get-content|get-childitem|get-item|get-location|resolve-path|test-path|select-string|get-process)\b[^;&|><`$()]*\s*$/i,
  /^\s*(?:rg|grep|findstr|where(?:\.exe)?|pwd)\b[^;&|><`$()]*\s*$/i,
  /^\s*(?:node|npm|pnpm|yarn|git|gh|copilot|agency)\s+(?:--version|-v|version)\s*$/i,
];

function normalizedToolName(toolName: string): string {
  return toolName.trim().toLowerCase();
}

function hasToolName(toolName: string, expected: string): boolean {
  return toolName === expected
    || toolName.endsWith(`.${expected}`)
    || toolName.endsWith(`/${expected}`)
    || toolName.endsWith(`:${expected}`)
    || toolName.endsWith(`__${expected}`)
    || toolName.endsWith(`-${expected}`);
}

function commandFromArgs(toolArgs: unknown): string {
  if (typeof toolArgs !== "object" || toolArgs === null || Array.isArray(toolArgs)) return "";
  const input = toolArgs as Record<string, unknown>;
  for (const key of ["command", "cmd", "script"]) {
    if (typeof input[key] === "string") return input[key];
  }
  return "";
}

function actionNameFromArgs(toolArgs: unknown): string {
  if (typeof toolArgs !== "object" || toolArgs === null || Array.isArray(toolArgs)) return "";
  const actionName = (toolArgs as Record<string, unknown>).actionName;
  return typeof actionName === "string" ? actionName.trim().toLowerCase() : "";
}

export interface DurableToolClassification {
  durable: boolean;
  reason: string | null;
}

export function classifyDurableToolCall(toolName: string, toolArgs: unknown): DurableToolClassification {
  const normalized = normalizedToolName(toolName);
  for (const name of DIRECT_WRITE_TOOLS) {
    if (hasToolName(normalized, name)) {
      return { durable: true, reason: `write tool ${name}` };
    }
  }
  if ([...SHELL_TOOLS].some((name) => hasToolName(normalized, name))) {
    const command = commandFromArgs(toolArgs);
    const pattern = MUTATING_SHELL_PATTERNS.find((candidate) => candidate.test(command));
    if (pattern !== undefined) return { durable: true, reason: "mutating shell command" };
    return READ_ONLY_SHELL_PATTERNS.some((candidate) => candidate.test(command))
      ? { durable: false, reason: null }
      : { durable: true, reason: "shell command not proven read-only" };
  }
  if (hasToolName(normalized, "invoke_canvas_action")) {
    return READ_ONLY_CANVAS_ACTIONS.has(actionNameFromArgs(toolArgs))
      ? { durable: false, reason: null }
      : { durable: true, reason: "canvas action not proven read-only" };
  }
  for (const name of READ_ONLY_TOOLS) {
    if (hasToolName(normalized, name)) return { durable: false, reason: null };
  }
  return { durable: true, reason: "tool not proven read-only" };
}

export type WriteGateStatus =
  | {
    status: "ready";
    verdict: "sufficient" | "partial" | "insufficient" | "invalid";
    decision: "proceed" | "gather-more-evidence";
    percent: number | null;
    reviewStatus: "pending" | "approved" | "rejected";
    readiness: "unvalidated" | "ready" | "needs-evidence" | "blocked";
    integrity: "validated" | "failed" | "unverified";
  }
  | { status: "unavailable"; code: string };

export function isMissingReviewGate(status: WriteGateStatus): boolean {
  return status.status === "unavailable" && status.code === "missing-review";
}

export async function readWriteGate(configPath = process.env.CONTEXT_OVERFLOW_CONFIG): Promise<WriteGateStatus> {
  try {
    const config = await loadConfig(configPath);
    const store = await openConfiguredStore(config);
    const stored = await readStoredReview(store);
    if (stored === null || stored.state.status === "invalidated") {
      return { status: "unavailable", code: "missing-review" };
    }
    const review = await loadReview(store, stored.state.anchorCaseHandle);
    if (review.pipeline !== undefined) {
      const sidecar = review.evidenceCoverage;
      if (review.state.schemaVersion !== 3 || sidecar === undefined) {
        return { status: "unavailable", code: "reprepare-required" };
      }
      return {
        status: "ready",
        verdict: sidecar.body.result.verdict,
        decision: sidecar.body.gate.decision,
        percent: sidecar.body.result.coverage,
        reviewStatus: review.state.status === "invalidated" ? "pending" : review.state.status,
        readiness: review.preparation.document.context.readiness.status,
        integrity: review.preparation.integrity,
      };
    }
    const receipt = await inspectReceipt(store, stored.state.anchorCaseHandle);
    if (receipt.schemaVersion !== 1) {
      return { status: "unavailable", code: "reprepare-required" };
    }
    return {
      status: "ready",
      verdict: receipt.gate.sufficiency.verdict,
      decision: receipt.gate.decision,
      percent: receipt.gate.sufficiency.percent,
      reviewStatus: receipt.status,
      readiness: receipt.readiness.status,
      integrity: "validated",
    };
  } catch (error) {
    const code = publicError(error).code;
    return { status: "unavailable", code: code === "missing-record" ? "missing-review" : code };
  }
}

export type WriteGateEnforcement =
  | { decision: "allow" }
  | { decision: "caution"; message: string }
  | { decision: "deny"; message: string };

export function enforceWriteGate(status: WriteGateStatus): WriteGateEnforcement {
  if (status.status === "unavailable") {
    return {
      decision: "deny",
      message: `Context Overflow could not validate the active evidence gate (${status.code}). Prepare and inspect a current receipt before a durable write.`,
    };
  }
  if (status.integrity !== "validated") {
    return {
      decision: "deny",
      message: status.integrity === "failed"
        ? "Context Overflow blocked this durable write because protected evidence integrity verification failed. Reprepare from trusted source evidence."
        : "Context Overflow blocked this durable write because this pipeline assessment has not completed real evidence integrity verification. Reprepare it first.",
    };
  }
  if (status.verdict === "invalid" || status.verdict === "insufficient") {
    return {
      decision: "deny",
      message: status.verdict === "invalid"
        ? "Context Overflow blocked this durable write because Evidence Coverage v2 is invalid."
        : `Context Overflow blocked this durable write: Evidence Coverage v2 is ${status.percent}% and insufficient. Add the required evidence and prepare again.`,
    };
  }
  if (status.verdict === "partial") {
    return {
      decision: "caution",
      message: `Context Overflow Evidence Coverage v2 is partial (${status.percent}%). The durable action may proceed, but the recorded evidence gaps must remain explicit.`,
    };
  }
  return { decision: "allow" };
}
