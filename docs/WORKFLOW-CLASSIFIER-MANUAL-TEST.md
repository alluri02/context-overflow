# Manually Test Workflow Classification

These checks exercise the installed automatic-paste path, including prompt
splitting, classification, persisted state, transport, and canvas rendering.
Run them from the repository root on Node 24.

## Verify the golden corpus offline

Build first because the verifier uses the same compiled classifier shipped in
the plugin:

```powershell
npm run build
npm run goldens:workflow
```

All five rows must say `PASS`. The command also verifies that every example has
at least 40 physical lines, the threshold for automatic paste review.

## Install the current build

For GitHub Copilot CLI:

```powershell
copilot --no-auto-update plugin marketplace add .
copilot --no-auto-update plugin install context-overflow@context-overflow-local
```

For GitHub Copilot Desktop, rebuild and reinstall the local artifact, then fully
restart Desktop as described in [COPILOT-PLUGIN-GUIDE.md](COPILOT-PLUGIN-GUIDE.md).

## Paste each golden

For each example, start a new conversation, put the complete example on the
clipboard, and paste it as one user message:

```powershell
Get-Content -Raw .\fixtures\workflow\01-explicit-ci.txt | Set-Clipboard
```

Do not send the file path as the prompt. Paste its contents. The Context
Overflow canvas should open before the model processes the large paste.

| File | Expected canvas classification | Why it is golden |
| --- | --- | --- |
| `01-explicit-ci.txt` | `ci_failure · 94%` | The task explicitly asks to fix a GitHub Actions check. |
| `02-ci-provenance.txt` | `ci_failure · 73%` | A terse task is resolved from CI provider, run, phase, and exit evidence. |
| `03-product-bug-in-ci.txt` | `bug_fix · 94%` | Explicit customer behavior wins even though CI reproduced the defect. |
| `04-local-test-failure.txt` | `bug_fix · 67%` | Expected/received assertion evidence supports a scored bug fix. |
| `05-inconclusive.txt` | `bug_fix · 50% · ambiguous` | No decisive feature exists, so the conservative fallback is visible. |

For every case, also verify:

1. The classification appears above the token estimate.
2. The reason is non-empty and matches the decision type.
3. The evidence sufficiency score still appears and is not presented as the
   classification confidence.
4. **Go ahead with original prompt**, **Use edited prompt and rescore**, and
   **Go ahead with edited prompt** still work.

## Verify reclassification after evidence changes

Open `05-inconclusive.txt`, add the following evidence to the editable reduced
prompt, and choose **Use edited prompt and rescore**:

```text
GitHub Actions failed. Process completed with exit code 1.
```

After rescoring, the workflow should change from ambiguous `bug_fix · 50%` to
decisive `ci_failure · 70%`. This confirms that added authorized evidence creates
a fresh classification rather than retaining stale state.

## Failure interpretation

- No canvas: confirm the host loaded the rebuilt and reinstalled plugin, and
  paste the contents with all 40-plus lines intact.
- Wrong offline result: run `npm run goldens:workflow` and inspect the failing
  row before debugging host integration.
- Offline passes but canvas differs: inspect the session-local `state.json` and
  confirm its `summary.workflow` matches the offline result; then reinstall and
  restart the host to rule out a stale bundle.