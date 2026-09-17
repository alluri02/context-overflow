import { randomUUID } from "node:crypto";
import type { ReviewStore } from "@context-overflow/retrieval";
import { ReviewError } from "./contracts.js";
import type { ReviewBinding } from "./contracts.js";
import {
  assertStoredEvidenceCoveragePermits, beginReviewChange, bindingFor, loadReview, validateReviewChange, writeReview,
} from "./workflow.js";

// Journal identity only, not package clearance: lets explicit local mutations
// revoke before touching potentially unreadable package/source bytes.
export { readReviewBinding as readInteractiveBinding } from "./workflow.js";

// Only trusted local click/TTY adapters import this subpath. Machine-facing
// integrations may consume/verify a decision, never call this granting path.
export async function recordUserDecision(
  store: ReviewStore,
  expectedAnchor: string,
  binding: ReviewBinding,
  choice: "approve" | "reject",
) {
  if (choice !== "approve" && choice !== "reject") {
    throw new ReviewError("invalid-request", "An explicit approve or reject decision is required.");
  }
  const { previous, changing } = await beginReviewChange(store, expectedAnchor, binding, choice === "approve" ? "approved" : "rejected");
  const preparation = await validateReviewChange(store, previous, changing);
  if (choice === "approve" && previous.state.schemaVersion === 1
    && preparation.document.context.readiness.status !== "ready") {
    throw new ReviewError("unsafe-readiness", "This case needs evidence or is blocked. Approval cannot override readiness. The review is invalidated; resolve the warnings, then explicitly reopen and inspect a freshly prepared case.");
  }
  if (choice === "approve") {
    await assertStoredEvidenceCoveragePermits(store, previous.state, "unsafe-readiness");
  }
  const decided = await writeReview(store, changing, {
    ...previous.state,
    revision: changing.state.revision + 1,
    status: choice === "approve" ? "approved" : "rejected",
    reason: choice === "approve" ? "approved" : "rejected",
    decision: choice === "approve" ? {
      id: randomUUID(), issuedAt: new Date().toISOString(), reviewedRevision: previous.state.revision,
    } : null,
  });
  return loadReview(store, expectedAnchor, bindingFor(decided.state));
}
