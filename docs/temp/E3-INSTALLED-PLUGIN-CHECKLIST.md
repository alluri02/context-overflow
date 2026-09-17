# E3 - Owner-operated installed-plugin acceptance checklist

This is the manual, human-operated companion to E1 (real engine, in-process)
and E2 (packaged plugin, fake host). Neither of those proves the actual
Copilot app loads and runs the built plugin correctly - only a human with the
real app can do that. This file is that checklist. It does not replace E2's
executable exact-payload assertions; it is evidence *in addition to* them.

Do this together with the user. Nothing here should be run unattended: every
"send"/"install"/"reload" step is a live action against the real app.

## 0. What this proves, and what it does not

- A screenshot alone is not proof of stage execution.
- A printed prompt alone is not proof of a host send.
- Passing E1/E2 does not prove the host loaded the new build - only step 2
  below does.
- If the host is unavailable or the plugin cannot load, mark this gate
  **blocked**, not passed. Do not infer a pass from local tests.

## 1. Record the session identity (fill in before starting)

| Field | Value |
| --- | --- |
| Source revision (`git rev-parse HEAD`) | |
| Built bundle identity (hash/timestamp of `dist\context-overflow`) | |
| Copilot app / host version | |
| Platform (OS, arch) | |
| Cold or warm session? | |
| Date/operator | |

To (re)build the exact bundle this checklist will install:

```powershell
cd C:\hack2026\context-overflow
npm run build
```

`dist\context-overflow` is the artifact to install. **Do not install the
source folder** (`apps\plugin\copilot-extension\context-overflow`) directly.

## 2. Install/reload and confirm the actual loaded version

1. Use the existing authorized install/reload procedure for this Copilot app
   to load `dist\context-overflow`.
2. Confirm the *actual loaded* plugin is this build, not a cached older one -
   e.g. restart the app fully after installing/reloading, and check for any
   version/identity surface the host exposes. A successful local test does
   not prove the host loaded it; only an observed, fresh load does.
3. Record what you observed in the table above (cold/warm, any host-visible
   build identifier).

If the plugin cannot load, or the host is unavailable: **stop, mark this gate
blocked**, and record why. Do not substitute E1/E2 results for this step.

## 3. Get the exact synthetic paste for each example

Use the read-only demo helper (added in E1) to print the exact text to paste
and the exact named files to add - do not retype or paraphrase fixture
content by hand, and do not let the helper do anything but print:

```powershell
cd C:\hack2026\context-overflow
node .\scripts\pipeline-demo.mjs list
node .\scripts\pipeline-demo.mjs paste unit-test-noise
node .\scripts\pipeline-demo.mjs paste ci-noise-gap
node .\scripts\pipeline-demo.mjs paste runtime-gap-conflict
```

Use `show` when you also want the case heading and named-file guidance; do not
paste that annotated output into Copilot. The helper only prints; it never installs, copies to the clipboard, sends,
changes models, edits files, or starts a host process. Copy/paste manually
from the terminal into the app.

Named files to add for each scenario live under
`fixtures\pipeline-pivot\<case-id>\` (e.g. `total.ts`, `total.test.ts` for
`unit-test-noise`). Use the app's own Update evidence / file picker to add
them - do not paste their contents as text.

## 4. Example A - `unit-test-noise` (expected label: `bug_fix`)

- [ ] In a new project session, paste the exact text from
      `pipeline-demo.mjs paste unit-test-noise`.
- [ ] The automatic paste review canvas opens before any model response.
- [ ] If the two files were not already supplied, the initial view honestly
      shows missing-file observations (this is expected, not a bug).
- [ ] Use Update evidence to add `total.ts` and `total.test.ts` as two
      distinct named sources (not merged into one anonymous paste).
- [ ] After both are added: the workflow label is `bug_fix`; the missing-file
      gap(s) clear; no other named gap remains.
- [ ] Both distinct failures (`total adds positive prices`,
      `total handles a single price`), their expected/received values
      (`6`/`5`, `4`/`3`), and the original task constraint ("Keep the public
      function signature unchanged") are all still visible in the reduced
      prompt.
- [ ] Compression/token numbers look sane (noticeably reduced vs. the raw
      paste) and match what the canvas displays elsewhere (score area, token
      counts).
- [ ] The score area shows the existing legacy sufficiency score, not a
      fabricated "verified"/100% claim. Look for the explicit
      pending/unimplemented verification wording.
- [ ] Click Go ahead once. Confirm (via whatever the host exposes, e.g. dev
      tools/network panel if available) that exactly one send happens, and it
      is not sent again if you click again.

## 5. Example B - `ci-noise-gap` (expected label: `ci_failure`)

- [ ] Paste the exact text from `pipeline-demo.mjs paste ci-noise-gap`. The
      same existing canvas opens (no new UI block).
- [ ] The workflow label is `ci_failure`, despite the log also containing
      test/compiler output.
- [ ] Both gaps are visible: the missing `app.ts` reference and the
      "capture was truncated" observation. Neither hides the other.
- [ ] Use Update evidence to add `app.ts`. Confirm only the named-file gap
      clears; the truncation gap remains.
- [ ] Add the separate, clearly-associated `complete-ci.log` file. Confirm
      the previously-remaining truncation gap now clears too, and that this
      took a second, distinct evidence update - one file did not clear both
      gaps.
- [ ] Protect and Verify are reached (their placeholder status is visible,
      not skipped) and neither blocks the review.
- [ ] Go ahead sends exactly once, and the sent text matches what was
      displayed at the moment of the click.

## 6. Example C - `runtime-gap-conflict` (expected label: `ci_failure`)

- [ ] Paste the exact text from `pipeline-demo.mjs paste runtime-gap-conflict`.
- [ ] The workflow label is `ci_failure` because the task explicitly requests
      an explanation; the runtime evidence subtype does not decide the outcome.
- [ ] The missing inner cause (`worker-inner.txt`) is named as a gap.
- [ ] Both incompatible `overall result:` declarations (`passed` and
      `failed`) are visible as a conflict - neither is silently chosen as
      "the" outcome, and no cause is invented.
- [ ] Gap and Conflict are both visible together; Noise reduction (if any)
      does not hide either.
- [ ] Go ahead sends the reviewed, warning-bearing projection - not the
      original raw dump, and not a silently-refreshed newer prompt.
- [ ] Optional control: start a fresh preparation from
      `runtime-gap-conflict\runtime-resolved.log` instead (one consistent
      outcome, cause present) and confirm the gaps/conflict that evidence
      actually resolves are cleared - and only those.

## 7. Shared interaction checks (apply across all three)

- [ ] Score area, token display, warning/missing-evidence area, scrollable
      prompt, and buttons all look like the existing, recognized layout - not
      a redesign.
- [ ] Refreshing/reopening the canvas does not create a new preparation
      generation by itself.
- [ ] Closing or cancelling a pending review sends nothing.
- [ ] Adding evidence invalidates the old displayed projection - going back
      to a stale view and clicking Go ahead there is rejected or clearly
      stale, not silently accepted.
- [ ] One explicit Go ahead uses the reviewed projection exactly once - no
      double-send from a double click.
- [ ] The incomplete-evidence warning (when present) travels inside the
      actual sent prompt, not only in the terminal/canvas display.
- [ ] No extra "allow writes" or "verify now" button appears anywhere -
      verification is honestly a placeholder, never presented as passed.
- [ ] If the configured/canonical handoff path is also in scope for this
      session, confirm it remains a separate transport with its own
      approval/isolation - do not conflate it with the automatic-paste flow
      above.

## 8. Record results

For each example (A/B/C), record: pass / fail / blocked, plus any deviation
from the checklist above, in enough detail that it doesn't depend on memory
(a short note per checkbox that didn't hold is enough - a screenshot is
supporting evidence, not a substitute for the note).

**Accept (from the plan):** all three examples show their expected
existing-canvas behavior; the known score area remains; both placeholders are
honest; update/cancel/continue behavior matches the accepted current
generation.

If any example is blocked or fails, do not mark E3 complete - record the
gate as blocked/failed with the reason, the same way E1/E2 would report a
real regression.
