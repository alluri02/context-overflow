# Model selection M1 — optional stage after all seven CQ checks

**Date:** 2026-09-17.
**Implementation:** foundation implemented; production composition remains disabled.
**Automated target validation:** PASS.
**Overall milestone release gate:** BLOCKED pending M0 source/live-host checks and
the remaining configured-path/host-context contract work. This is not full model
selection or an enabled customer-facing feature.

## Delivered

- New [model-selection package](../../packages/model-selection/package.json) with
  [domain contracts](../../packages/model-selection/src/domain/contracts.ts),
  [selector port](../../packages/model-selection/src/ports/model-selector.ts), and
  [application use case](../../packages/model-selection/src/application/assess-model-selection.ts).
- Explicit completion contract: CQ-01 through CQ-07 exactly once, in canonical
  order. A signal may be not applicable; completion does not imply sufficient evidence.
- Optional downstream integration in [automatic paste workflow](../../apps/plugin/src/paste-workflow.ts).
  It runs after receipt generation and exact suggested-prompt projection, including
  rescore and evidence-addition paths. No eighth CQ entry and no legacy facts change.
- Exact prompt hash, review generation/revision and tokenizer provenance bound to
  a separate optional summary result. No duplicate prompt contents in advice.
- Frozen selector input, strict output validation, duplicate/unlisted recommendation
  checks, evidence-gate precedence, bounded deadline, cancellation and redacted errors.
- No concrete adapter by default: ordinary prompts pass through and disabled
  automatic review has the same summary shape. No network, inference, model switch
  or host session creation is added.
- Suggested-only advice is removed when dispatching a different edited/original
  payload. Full refresh/reassessment for alternate payloads remains M4 work.
- Workspace/build/lockfile wiring and `npm run test:model-selection`.
- Unique fake-host sessions and owned-directory cleanup in the
  [packaged extension harness](../../tests/pipeline-plugin-e2e.test.ts).

## Acceptance-to-test mapping

| Acceptance | Evidence |
| --- | --- |
| Seven existing signals precede selection; no eighth signal | [Contract tests](../../tests/model-selection.test.ts), [workflow tests](../../tests/model-selection-workflow.test.ts). |
| Exact suggested prompt, not original paste/receipt HTML | Workflow capture compares selector text and digest to the published projection; Unicode/CRLF unit coverage. |
| Existing gate remains authoritative | Unit precedence tests and workflow pending-write denial/explicit-continuation tests. |
| No adapter mutation, prompt rewriting or raw error disclosure | Frozen input, strict schemas, malicious-output and exception-redaction tests. |
| Disabled/failed selector preserves normal behavior | Unit/workflow tests and all three [packaged stage modes](../../tests/model-selection-e2e.test.ts). |
| Rescore/evidence changes bind new advice | Workflow generation/projection tests and reload/tamper tests. |
| Original/edited continuation remains byte-exact | Workflow alternate-send checks; packaged canvas captures selected bytes and rejects stale/duplicate dispatch. |
| Package is independent of source checkout and host SDK | Import-boundary test, external bundled runtime/canvas E2E, existing external bundle import guard. |

## Commands executed and actual results

Environment: Windows; Node 24.19.0; npm 11.17.0; target baseline HEAD
`3066916a3f758268ee98ce53129579ed5519a1d3` plus uncommitted changes listed above.

| Check | Result |
| --- | --- |
| `npm install --offline --ignore-scripts --no-audit --no-fund` | Exit 0; registers local workspace only; no dependency version upgrades. |
| `npm run typecheck` | Exit 0; no compiler errors. |
| `npm run test:model-selection` | Exit 0; build and focused regression tests pass. |
| Explicit TAP rerun of new model-selection suites plus packaged pipeline, bundle and boundary suites | 35 tests; 35 passed, 0 failed, 0 skipped, 0 cancelled; exit 0. |
| Full `node --test --test-reporter=tap tests/*.test.ts` against rebuilt artifact | 556 tests; 555 passed, 0 failed, 1 skipped, 0 cancelled; exit 0; about 242 seconds. |
| Isolated platform-suite rerun | 28 tests; 27 passed, 0 failed, 1 skipped; exit 0. |
| `git diff --check` | Exit 0. |
| Editor diagnostics on changed TypeScript/tests | No errors. |

The one skip is the existing **real unreadable file errors propagate through the
executable where POSIX permissions are available** test. It is explicitly excluded
on Windows; it is not a skipped model-selection test or a failed release gate for
the Windows feature. No production live-host tests are included in these totals.

Terminal output provided the exit codes/TAP counts; this record preserves the
summary. Separate raw log artifacts were not saved. An earlier full-suite execution
report timed out without retrievable results; only the completed explicit TAP rerun
above is used as evidence of a passing full suite.

## Browser E2E smoke

Started the actual bundled paste canvas on a temporary loopback server with a
synthetic, no-host selector and the existing full TAP fixture. The server sent only
to a local capture callback, never to Copilot.

Verified through browser controls:

1. Review loads: existing 64% evidence score, seven-signal-derived context action,
   estimated counts (12,587 original → 210 suggested), editor and three choices.
2. Rescore succeeds and displays the new prompt/receipt without a rendering error.
3. Replace editor text with a synthetic Unicode diagnostic prompt and choose
   **Go ahead with edited prompt**.
4. Local callback captures 72 UTF-8 bytes; the UI shows the active/continued state
   and disables repeat submission controls. Automated tests separately assert exact
   byte equality, not just byte length.
5. Stop the temporary server and remove only its own temporary directory.

No new recommendation card is claimed: UI changes belong to M5. Browser snapshots
were inspected in-session; no screenshots or recording files were saved.

Observed existing behavior, not changed here: rescore wraps the previously suggested
text with the task/evidence projection again; after an alternate edited send the
screen still renders the canonical suggested text. M4/M5 must distinguish the
selected dispatch payload and its advice without changing existing handoff bytes.

## Remaining scope and limitations

- MF-01–MF-04 source classifiers, curated policies and full parity suite: M2.
- Host model/catalog adapter, validated catalog entry shape, session provenance,
  virtual `auto` handling and real-host capability test: M3.
- Current model/policy/catalog fingerprints are not yet in this foundation result;
  do not enable a production selector until the versioned contract is extended.
- Configured review/MCP path, sidecar freshness, draft/original reassessment,
  live model changes and multi-tab cancellation: M3/M4.
- Both final output cards with model recommendation and token results: M5.
- Optional bounded semantic adviser: M6. No live adviser or implicit inference used.
- Source license/fixture inventory/baseline and CLI/Desktop live smoke remain M0
  blockers; no full-port or live validation sign-off is implied.

## Rollback and review

Do not supply `AutomaticPasteWorkflowOptions.modelSelection` to keep the feature
disabled; that is the current production default. A new reader without selection
enabled can still read the optional result and validates its binding. Compatibility
with *old binaries* reading new optional records has not been claimed or tested;
before enabling the feature, finish the planned versioned-reader/rollback policy.

Read-only implementation review found no concrete defect in the delivered stage.
Human release sign-off has not occurred. Existing customer extension edits were
preserved throughout; no plugin reinstall or customer application restart occurred.