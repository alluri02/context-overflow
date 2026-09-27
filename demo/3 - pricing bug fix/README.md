# Demo 3 - pricing bug fix with "+" (bug-fix workflow)

A checkout team's CI run fails two discount tests. The developer pastes the CI
log together with a copy of the file they suspect. The demo shows how the "+"
attachment unlocks reduction, how missing files are named, and how the model is
held until you decide.

## Files

- `workspace/` - a small pricing service. Open this folder as the Copilot project.
  - `src/pricing/discount.ts` - contains the bug (coupon rates stack with the
    member rate).
  - `tests/pricing/discount.test.ts` - the failing tests.
- `prompt.txt` - the paste: task, CI log (npm install noise, 48 passing TAP
  results, 2 failures) and a pasted copy of `src/pricing/discount.ts`.

## Steps

1. **Attach the suspect file with "+".** In a new Copilot conversation, click
   **+** and attach `src/pricing/discount.ts`.
2. **Paste the capture.** Copy all of `prompt.txt` into the chat box and send.
   The **Context Overflow paste review** opens. Nothing is sent to the model.
   Expect:
   - Workflow `bug-fix`, Evidence Coverage **90% · partial**.
   - Estimated prompt context **~1,370 -> ~480 tokens (about 65% reduced)**: 9 repeated
     `npm warn` lines and the 48 passing `ok` lines are folded.
   - CQ-01: the pasted copy of `discount.ts` is replaced by
     `[discount.ts lines 1-28: identical to the attached file ...]`.
   - Suggested next steps name `tests/pricing/discount.test.ts`.

   Optional comparison: repeat steps 1-2 without the "+" attachment. The paste
   then contains source code, so the reducer keeps everything (0% reduced) and
   `src/pricing/discount.ts` is also listed as a missing file. Attaching
   `src/pricing/discount.ts` with **Attach files** in the panel and rescoring
   has the same effect as "+": the pasted copy becomes a reference and the log
   is reduced.
3. **Try to skip the review.** While the panel is open, type
   `Just fix it` in the chat and send. The prompt is held and the model does not
   answer or run tools.
4. **Attach the named test file.** In the panel choose **@ Add evidence ->
   Attach files**, type `discount`, tick `tests/pricing/discount.test.ts` and
   click **Attach selected files**, then **Use edited prompt and rescore**. It
   appears under **Attached files** as *attached*.
5. **See the score rise.** The named-file suggestion disappears and Evidence
   Coverage rises to **100% · sufficient**: every project file the failing
   stack names is now supplied, so the expected/actual values can be traced to
   the code that produced them.
6. **Send.** Click **Go ahead with edited prompt**. The model receives the
   ~480-token reduced prompt plus `tests/pricing/discount.test.ts` as an
   attachment, and `discount.ts` through your "+" attachment. With sufficient
   evidence, the model can edit `discount.ts` under your normal Copilot
   permissions.

## What to point out

- The same paste costs about 1,370 estimated prompt tokens raw and about 480 prepared.
- Supplying the files the failure names moves the score from 90% to 100%.
- The model never saw the paste before you decided.
- Every omission (`[9 additional exact repeated copies omitted.]`,
  `[Successful boilerplate omitted.]`) is reversible from the local receipt.
