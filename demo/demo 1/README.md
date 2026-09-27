# Demo 1 - complex CI evidence, paste one trace, and rescore

This is a manual plugin test for the existing `ci_failure` workflow, modeled
after the richer offline demos in the local token-compression fixture corpus.
The initial packet is a 158-line CI/Vitest capture with six suites, setup and
cleanup records, environment metadata, 80 repetitive progress records, two
visible failures, two omitted failure blocks, stack frames, nested causes, and
an explicit truncation marker.

## Files

- `prompt.txt` - copy the complete clipped CI/Vitest capture into a new
  Copilot conversation.
- `initial/ci-run-clipped.txt` - duplicate initial capture for comparison.
- `missing evidence/missing-failure-blocks.txt` - bounded follow-up file with
  the two omitted failure blocks.
- `missing evidence/complete-run.txt` - evidence-only complete capture for a
  separate fresh-run comparison. Do not append the entire file to the
  generated prompt; use the bounded attachment for normal rescore.
- `missing evidence/truncated-trace.txt` - one small trace continuation to
  paste into the review canvas instead of selecting a file.
- `missing evidence/source snapshots/src/` - source files at the paths the
  stack frames name (`src/orders/calculate-total.ts`,
  `src/reservations/clock.ts`, `src/delivery/cutoff.ts`, `src/returns/credit.ts`).
- `alternate/prompt-node-v8.txt` - separate 438-line Node/V8 stress packet
  with four independent failures.
- `demo-1.json` - machine-readable scenario metadata.

## Manual test

1. Open a new Copilot conversation.
2. Copy all of `prompt.txt`, paste it into the conversation, and submit it.
3. Confirm that the Context Overflow paste review opens before the prompt is
   sent. There should be no model send yet.
4. Copy `missing evidence/truncated-trace.txt`, choose `@ Add evidence` ->
   `Add terminal output`, paste it, click **Insert terminal output**, then
   click **Use edited prompt and rescore**.
5. Confirm that the canvas shows a fresh pending review, the trace
   continuation is present, the binding/revision changed, and the send count
   is still zero.
6. Start again from `prompt.txt` to test file additions. Open this folder as
   the Copilot project, choose `@ Add evidence` -> `Attach files`, tick
   `missing evidence/source snapshots/src/reservations/clock.ts`,
   `missing evidence/source snapshots/src/orders/calculate-total.ts` and
   `missing evidence/missing-failure-blocks.txt`, then rescore. The two source
   files leave the named-file list; the added failure blocks name
   `src/delivery/cutoff.ts` and `src/returns/credit.ts`, which you can attach
   next. **Upload from this computer…** works the same way, because uploads are
   matched by file name.
7. Only after reviewing the latest receipt, click **Go ahead with edited
   prompt**. Confirm that exactly one prompt is sent and it matches the latest
   displayed suggested prompt.
8. Use `missing evidence/complete-run.txt` only as a separate fresh-run
   comparison. Use `alternate/prompt-node-v8.txt` as a separate large-input
   stress case.

The initial packet is intentionally not a single clean stack trace: successful
suite output, CI setup, cleanup records, repeated progress, and the truncation
marker are all part of the evidence. The reducer should preserve independent
failure identities and expected/actual values while safely omitting repetitive
success records.

All user-facing prompt and evidence files contain only intended task, log, and
trace content.
