# Demo 2 - nightly worker incident (ci-failure workflow)

A nightly integration job fails with `ERR_LEASE_LOST`. The CI log viewer clipped
the failure, so the pasted capture hides the cause. The full job log is in the
workspace. The demo shows truncation detection, attaching a long log as a reduced
copy, adding terminal output, and a later paste being reviewed again.

## Files

- `workspace/` - a queue worker service. Open this folder as the Copilot project.
  - `logs/ci-run-4812-full.log` - the complete 418-line job log, including the
    `Caused by: TimeoutError` the viewer hid.
  - `services/worker/src/...` - the lease manager, scheduler and lease store.
- `prompt.txt` - the clipped 137-line capture: 25 repeated lock-wait blocks, 30
  heartbeat lines, passing suites, and the failure ending in
  `... 6 more lines truncated by the log viewer ...`.
- `captures/redis-slowlog.txt` - terminal output from `redis-cli slowlog get`.
- `captures/rerun-4813.txt` - a later run's failure, pasted after the first
  decision.

## Steps

1. **Paste the clipped capture.** Open `workspace/` as the Copilot project,
   paste all of `prompt.txt` into a new conversation and send. The review opens
   and nothing is sent. Expect:
   - Workflow `ci-failure`, Evidence Coverage **65% · insufficient**.
   - Causal evidence *absent*; CQ-03 flags the truncated capture.
   - Estimated context **~1,460 -> ~580 tokens (about 61% reduced)**: the 25
     identical lock-wait blocks and the heartbeat lines are collapsed.
   - **Model suggestion:** a deeper-reasoning model. The request weighs two
     competing causes across multiple services, so the card explains that the
     task involves several reasoning factors. If you are already on a
     deeper-reasoning model, it may suggest a peer or keep yours.
2. **Ask anyway.** Type `What's the root cause?` in the chat. It is held; the
   model does not guess from the clipped log.
3. **Attach the full log.** Choose **@ Add evidence -> Attach files**, type
   `ci-run`, tick `logs/ci-run-4812-full.log` and attach it. The chip reads
   *reduced copy*: the model will get a reduced version, not all 418 lines.
4. **Add terminal output.** Choose **@ Add evidence -> Add terminal output**,
   paste `captures/redis-slowlog.txt` and click **Insert terminal output**.
5. **Rescore.** Click **Use edited prompt and rescore**. Evidence Coverage rises
   to **80% · partial**: the attached log supplies the hidden
   `Caused by: TimeoutError: lease store request timed out after 5000ms`.
6. **Send.** Click **Go ahead with edited prompt**. The model receives the
   reduced prompt and `logs/ci-run-4812-full.log (reduced)`, a 64-line copy of
   the 418-line log with the failure, cause and Redis slowlog intact.
7. **Paste the next failure.** After the answer, paste
   `captures/rerun-4813.txt`. A new review opens (**80% · partial**, about 58%
   reduced). A second paste is never passed through just because an earlier
   one was approved.

## What to point out

- The clipped capture is scored as insufficient because it hides the cause, not
  because it is short.
- Attaching a long log sends a reduced copy, so the model gets the evidence
  without the 400 lines of noise.
- Optional: also attach `services/worker/src/queue/lease.ts`,
  `services/worker/src/queue/scheduler.ts` and
  `services/worker/src/store/lease-store.ts`. They leave the named-file list,
  and coverage stays at 80%: attached code is read as source, not as failures.
