# Model selection M0 — baseline and host feasibility

**Date:** 2026-09-17.
**Overall milestone status:** BLOCKED / PARTIAL — local feasibility and target
baseline inspected; live-host and source-port readiness gates are not complete.

## Scope and provenance

- Source revision recorded by the plan: `da178fe075dc5a7d3454781d88038a4bc45c1398`.
- Target baseline HEAD: `3066916a3f758268ee98ce53129579ed5519a1d3`.
- Windows; Node 24.19.0; npm 11.17.0; declared Copilot SDK 1.0.13.
- Existing local [extension entrypoint](../../apps/plugin/copilot-extension/context-overflow/extension.mjs)
  change selects session-scoped temporary storage rather than workspace storage.
  That change was inspected and preserved, not overwritten.
- No source model-fit implementation or fixtures have been copied yet. No source
  license file was present in the attached repository root listing. Attribution and
  source-port disposition must be recorded before source copying; this M1 foundation
  consists of new target contracts and integration code.

## SDK feasibility evidence

Local installed SDK declarations/implementation establish:

1. `joinSession()` returns `CopilotSession` joined through the parent process.
2. `session.rpc.model.getCurrent()` is a declared experimental session API.
   The returned `modelId` is optional; missing ID requires an explicit unavailable
   state. Virtual `auto` selection must not be misreported as a concrete model.
3. `session.rpc.model.list()` is a declared experimental session API using that
   session's own authentication and integration context.
4. Its `list` is `JsonValue[]`, not a validated typed roster. Model price-category
   entries may include picker-disabled models and are not an availability list.

This removes the *declaration discovery* blocker in the initial plan, but does not
prove the installed CLI/Desktop implements or permits these APIs. No customer model
was queried; no session was created, switched, resumed or sent a prompt for this work.
The isolated [evaluation worker](../../apps/plugin/src/copilot-worker.ts) remains
unchanged and is not a customer-model discovery fallback.

## Target baseline validation

| Check | Actual result |
| --- | --- |
| `npm run typecheck` | Exit 0. |
| `npm run build` | Exit 0; existing Vite Node-module externalization and mixed static/dynamic import warnings. |
| Existing paste workflow, plugin boundaries, bundle and packaged pipeline E2E | 27 tests; 25 passed, 2 failed, 0 skipped; exit 1. |

The two baseline failures were the packaged fake-host registration journey and
cancellation journey, both timing out waiting for a canvas. The fake SDK used a
fixed session ID across independent tests, so the existing temporary-storage change
allowed persisted state to collide between runs. M1 updates only the harness to use
unique session IDs and remove its own session directory at teardown. The existing
extension storage behavior is retained.

## Outstanding M0 gates

- Source baseline typecheck/build/tests and final source fixture inventory: NOT RUN.
- Source copy/notice disposition: NOT COMPLETE; no source code copied in this step.
- Actual CLI/Desktop host capability and current-model-selector comparison: NOT RUN.
- Live configured-source prepare/approve/handoff smoke: NOT RUN.
- Host/SDK support-matrix and release sign-off: NOT COMPLETE.

Independent foundation development uses fake adapters as allowed by the
[implementation plan](../MODEL-SELECTION-PORTING-PLAN.md). It does not convert these
blocked release gates into passes.