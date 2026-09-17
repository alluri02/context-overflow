# Porting a New Context-Quality Signal

This guide covers porting a deterministic context-quality signal into Context
Overflow. A signal reports a fact about the supplied context; it must not guess
at a root cause or replace the evidence sufficiency gate.

## 1. Define the signal before writing code

Write down the following:

- A stable ID, label, and one-sentence purpose.
- The structured inputs needed to derive it.
- Exact rules for `present`, `partial`, `absent`, and `not-applicable`.
- The user action, if any, that the signal should influence.
- A positive, negative, ambiguous, and not-applicable fixture.
- Which source ranges, evidence records, warnings, transformations, or binding
  checks support the result.

The result must be reproducible from local records. Do not call a model, inspect
rendered receipt text, infer from filenames alone, or discard contradictory
evidence.

## 2. Put the fact in the owning layer

Use the lowest layer that directly owns the fact:

| Concern | Owner |
| --- | --- |
| Artifact family detection | `packages/classifiers` |
| Source ranges and protected evidence | `packages/evidence` |
| Shared schemas and deterministic fact derivation | `packages/core` |
| Omission and retention decisions | `packages/reducer` |
| Review binding and receipt projection | `packages/review` |
| Copilot tool and canvas presentation | `apps/plugin` |

If the signal needs new analysis, add a typed fact report in `packages/core/src`
and export it from `packages/core/src/index.ts`. Keep source identities and exact
ranges in that report when they are available. The signal matrix should consume
the report rather than reimplementing its analysis.

Reduction behavior needs a separate safety argument. A signal may describe a
candidate without making it foldable. Any new omission must remain reversible,
must not overlap protected evidence, and must retain a retrieval handle and
canonical transformation record.

## 3. Extend the signal contract

The contract lives in `packages/core/src/signals.ts`.

1. Add the ID to `DeveloperSignalIdSchema`.
2. Add its label to `LABELS`.
3. Add any typed input report to `SignalInput`.
4. Append exactly one result in `deriveDeveloperSignals` in canonical ID order.
5. Update the fixed matrix length in `DeveloperSignalMatrixSchema`.

The current matrix is exactly seven entries and uses method
`developer-signals-v1`. Changing its IDs or length changes a persisted and API
contract. For a deliberately breaking pre-release update, change all strict
consumers and tests together. If old receipts must remain readable, introduce a
versioned v2 schema and a v1/v2 union instead of silently changing v1.

Every finding must explain the observed status without claiming more than the
underlying facts prove. Use `not-applicable` when the operation or prerequisite
was not requested; use `absent` only when the check ran and established absence.

## 4. Wire every derivation path

There are two primary paths:

- `packages/review/src/receipt.ts` derives signals for local receipts and the
  automatic-paste workflow.
- `apps/plugin/src/tools.ts` derives the richer `context-overflow-facts` response
  using source matches, repetition facts, and missing-fact reports.

Pass the same structured fact report to both paths where possible. A signal must
not change status merely because it was viewed through the MCP facts tool rather
than a review receipt. When a prerequisite is intentionally unavailable in one
path, specify and test its fallback status.

Also update strict downstream bounds and assumptions. At the time of writing,
these include:

- `apps/plugin/src/paste-workflow.ts`: summary signal count and
  `selectActedSignal` priority.
- `apps/plugin/src/contracts.ts`: consumes `DeveloperSignalMatrixSchema` through
  `FactsSchema`.
- `apps/cli/src/preparation.ts`: renders every matrix entry generically.
- `apps/preview/src/ui/App.tsx`: renders every matrix entry generically.
- `apps/plugin/copilot-extension/context-overflow/paste-canvas.mjs`: renders only
  the selected automatic-paste action.

Only add a signal to `selectActedSignal` when it represents the single most useful
action to show in the automatic canvas. Define its priority relative to scoped
reduction, repetition, truncation, and missing evidence; do not rely on array
order accidentally.

## 5. Add focused tests

Start with a dedicated unit test beside `tests/signals.test.ts`. Cover every
status the signal can return and assert the finding's important claim. Add tests
at the layer that produces any new facts or transformations.

Then update contract and integration assertions that currently expect seven
signals:

- `tests/review.test.ts`
- `tests/plugin-boundaries.test.ts`
- `tests/paste-workflow.test.ts`
- `tests/prep-cli.test.ts`
- `tests/paste-canvas.test.ts` when selection or presentation changes

Use a realistic fixture for the originating behavior. Assert provenance and
retention directly for reduction signals: protected bytes survive byte-exact,
omitted bytes are retrievable, and ambiguous cases fail closed.

Run the narrow tests first:

```powershell
npm run build
node --test tests/signals.test.ts tests/review.test.ts tests/plugin-boundaries.test.ts
```

Add the signal's owning tests and automatic-paste tests when applicable, then run
the repository checks:

```powershell
npm run typecheck
npm test
```

## 6. Validate the packaged behavior

For a Copilot-visible signal, rebuild the Agent Plugins artifact and verify the
actual bundle, not only workspace imports:

```powershell
npm run build
node --test tests/plugin-bundle.test.ts tests/paste-workflow.test.ts tests/paste-canvas.test.ts
```

Reinstall the built artifact and restart GitHub Copilot before manual testing.
Use the positive, negative, ambiguous, and not-applicable fixtures. Confirm that:

- Receipt and facts-tool statuses agree.
- The selected canvas action is deterministic.
- The suggested prompt does not contain local receipt metadata.
- Approval sends exactly the displayed suggested prompt.
- Canonical source, mappings, retrieval data, and review binding remain intact.

## Port checklist

- [ ] Semantics and all statuses are specified.
- [ ] Analysis is deterministic and lives in the owning layer.
- [ ] Evidence provenance is retained.
- [ ] Signal schema, label, matrix order, length, and version are intentional.
- [ ] Receipt and MCP facts paths are wired consistently.
- [ ] Automatic canvas priority is explicit or intentionally unchanged.
- [ ] Unit, contract, integration, and bundle tests pass.
- [ ] Reduction remains conservative, reversible, and fail-closed.
- [ ] The rebuilt plugin was manually checked in GitHub Copilot.
