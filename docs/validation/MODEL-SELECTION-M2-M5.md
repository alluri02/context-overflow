# Model-selection deterministic and canvas increment

Date: 2026-09-17. **Local implementation validated; live-host release gate NOT RUN.**
This delivers the deterministic/host/canvas slices of M2–M5, not the entire M0–M8
migration. Earlier M0/M1 records remain historical results.

## Scope and architecture

- MF-01 exact operations, MF-02 bounded routine tasks, MF-03 reasoning intensity,
  and MF-04 context pressure are pure deterministic domain policies. All 18 source
  default curated entries are retained; host availability is a separate input.
- Existing CQ-01–CQ-07 count, order, gate precedence, and exact-text handoff remain
  unchanged. Model review follows their completed projection. Missing evidence
  and blocked readiness suppress model-change recommendations.
- The automatic canvas binds the exact suggested or explicitly refreshed edited
  prompt. Configured review binds the actual prepared handoff text. Token counts
  use the target UTF-8 estimate, not the source UTF-16 heuristic.
- The model-selection package owns domain contracts, policy, advisory application
  logic and ports. The plugin owns joined-session adapters and ephemeral serialized
  decision state; both canvas adapters share that controller.
- The user explicitly expanded scope to accept/reject. Accept requests a checked
  host switch, never automatic routing. Reject leaves the host unchanged. Neither
  operation approves a receipt, sends a prompt, or performs inference.

Implementation anchors:

- [Policy and eligibility](../../packages/model-selection/src/domain/capability-policy.ts)
- [Task-fit classifiers](../../packages/model-selection/src/domain/task-fit.ts)
- [Host adapter](../../apps/plugin/src/customer-model.ts)
- [Bound decision controller](../../apps/plugin/src/model-review.ts)
- [Runtime composition](../../apps/plugin/src/extension-runtime.ts)
- [Automatic canvas](../../apps/plugin/copilot-extension/context-overflow/paste-canvas.mjs)
- [Configured model panel](../../apps/preview/src/ui/ModelAdvicePanel.tsx)

## Host and decision safeguards

The installed SDK 1.0.13 declarations expose joined-session `model.getCurrent`,
`model.list`, and `model.switchTo`. The isolated evaluation worker is not used.
Catalog parsing validates IDs/flags, retains all host entries including uncurated,
provider-qualified and disabled models, and does not substitute price categories.
The catalog bound is 10,000 entries, distinct from the 256 curated candidate bound.
The configured model endpoint has its own bounded response budget so receipt-page
limits do not truncate a full catalog.

Decisions bind advice ID, prompt digest, review identity, policy and host snapshot.
The browser never supplies a target model ID. The host adapter rereads metadata,
checks target availability, calls `switchTo` with `requireAvailable: true` and
`runCompactionPreflight: true`, and reads the current model again. Only matching
immediate results are accepted. Queuing, compaction confirmation, timeout or other
uncertainty disables blind retries. Closing cancels pending metadata operations.
Both HTTP surfaces prevent context/approval mutations during a model decision.

## Validation results

| Check | Result |
| --- | --- |
| Typecheck, including tests | PASS, exit 0 |
| Production build and bundle | PASS, exit 0 |
| Final focused model/canvas/preview/packaged tests | **87 passed, 0 failed**, exit 0 |
| `npm test` after browser fix | PASS, exit 0 |
| Explicit final TAP regression run after browser fix | **609 tests: 608 passed, 0 failed, 1 skipped**, exit 0 |
| Diff whitespace check | PASS, exit 0 |
| Actual customer-host catalog/switch/inference | **NOT RUN** |

The skip is the existing POSIX unreadable-file test on Windows. Environment:
Node 24.19.0, npm 11.17.0; both satisfy the repository's declared version ranges.

Automated coverage includes task/risk/conflict/capacity policies; Unicode prompt
bindings; missing metadata; malformed catalogs; all 10,000 catalog entries through
the configured HTTP endpoint; disabled/uncurated IDs; cancellation/timeouts; stale
review/draft/advice; duplicate/concurrent acceptance; queued/unconfirmed outcomes;
forged model IDs; HTTP authentication; and model decisions separated from sending.
[Canvas HTTP tests](../../tests/model-selection-canvas.test.ts) use the actual
controller and adapter with a synthetic ready-context fixture. Existing
[workflow tests](../../tests/model-selection-workflow.test.ts) and
[packaged E2E](../../tests/model-selection-e2e.test.ts) verify real pipeline bindings
and gate precedence without pretending the synthetic readiness is a CQ verdict.

### Browser checks

Both loopback canvases rendered model facts, current/suggested IDs, token estimates
and all four synthetic host models. Automatic draft editing disabled stale advice;
refresh evaluated the exact 10-token edit. Reject changed nothing; refreshed accept
confirmed one fake switch. Only a later explicit continue emitted the exact draft
`Write a commit message for this change.` to a local capture callback.

Configured React reject/refresh/accept worked and the receipt stayed pending.
An HTML-like host model label was rendered as literal text, with zero injected
image elements in either catalog. These checks used a **synthetic host, synthetic
policy, and explicitly synthetic ready gate** to exercise the buttons. No real
model was switched and no inference was performed.

Browser validation found a startup `Buffer is not defined` error from an eager
Node-only review journal import. Extracting the unchanged shared schema into
[a browser-facing module](../../packages/review/src/pipeline-facts-schema.ts)
fixed startup. A built-client regression test guards the original eager import.

The integrated browser's normal stability/scroll clicks timed out; forced clicks
and DOM-triggered button events were needed. This validates rendered DOM and
application behavior, **not** an unqualified visual/accessibility sign-off.
Temporary servers, harness and logs were removed; no live host was reinstalled
or restarted by these validation steps.

## Remaining release gates

1. Validate real host roster JSON variants and experimental RPC support with the
   signed-in customer. Virtual `auto` is not a resolved backend model identity.
2. The SDK provides no atomic compare-and-switch/send guarantee. Another host
   action or external review process can race a local check. Model identity is
   observed, not locked or guaranteed for the eventual provider invocation.
3. Decisions and uncertainty are canvas-lifetime state, not a durable transaction.
   A new canvas/process does not prove that a previously queued switch completed.
4. Original-prompt continuation does not reuse reduced-prompt advice. Automatic
   host changes are not subscribed to; freshness is checked on refresh/accept.
5. Full source-suite differential fixtures, local JSON policy override loading,
   semantic-adviser port (M6), durable advice/MCP projection, formal accessibility,
   and remaining rollout/release sign-off are not claimed complete.
6. Source HEAD remains `da178fe075dc5a7d3454781d88038a4bc45c1398`; target baseline
   `3066916a3f758268ee98ce53129579ed5519a1d3`. Source notice disposition and other M0
   gates remain as recorded. The user's pre-existing session-local tmp storage
   change in the extension entrypoint is preserved.

## Rollback boundary

Omit the optional model-review controller from canvas composition to remove the
new model feature. Standalone/unconfigured preview remains supported without it.
The prior optional M1 persisted selection stage stays opt-in; the new joined
canvas integration uses ephemeral results and does not rewrite historical data.