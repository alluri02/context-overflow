# Local telemetry setup

This guide enables local production telemetry for the Context Overflow
automatic-paste flow and opens the local metrics dashboard.

## Prerequisites

- Node.js 24
- npm 11
- GitHub Copilot or Agency with the Context Overflow plugin enabled

From the repository root:

```powershell
cd C:\Users\snehapadhi\repos\hackathon26\context-overflow
npm ci
npm run build
```

## Enable telemetry

Run the one-time setup command:

```powershell
npm run --silent cli -- telemetry setup
```

This creates:

```text
%LOCALAPPDATA%\ContextOverflow\telemetry.json
%LOCALAPPDATA%\ContextOverflow\telemetry\
```

For Agency Copilot:

```powershell
npm run --silent cli -- telemetry setup --host agency-copilot
```

To change the saved default audit directory:

```powershell
npm run --silent cli -- telemetry setup `
  --audit-root 'C:\ContextOverflowLocal\telemetry'
```

Restart the host after setup.

## Install or refresh the plugin

### GitHub Copilot

```powershell
copilot --no-auto-update plugin marketplace add .
copilot --no-auto-update plugin install context-overflow@context-overflow-local
```

### Agency Copilot

```powershell
$plugin = (Resolve-Path .\dist\context-overflow).Path

agency --no-aec plugin install "local:$plugin" `
  --engine copilot `
  --cache-policy skip `
  --fetch-mode foreground `
  --update-check-ttl 0
```

## Produce telemetry

In a new Copilot session:

1. Paste at least 40 lines, or approximately 1,000 tokens, of recognized
   developer evidence.
2. Review the Context Overflow assessment.
3. Continue with the edited prompt, add evidence and rescore, choose the
   original prompt, or cancel. Model advice for a different draft is discarded.
4. Allow the turn to finish.

By default, audit files are written under:

```text
%LOCALAPPDATA%\ContextOverflow\telemetry\
  .gitignore
  sessions\
    <audit-session-id>.session\
      session.json
      events\
        <producer-id>.jsonl
```

## Run the dashboard

```powershell
npm run dashboard
```

Open the complete capability URL printed in the terminal. Keep the process
running while using the dashboard.

To inspect another audit root for one dashboard run without changing the saved
configuration:

```powershell
npm run --silent cli -- dashboard `
  --audit-root 'C:\AnotherTelemetryDirectory'
```

To inspect the report as JSON:

```powershell
npm run --silent cli -- dashboard `
  --json
```

## Run with mock data

```powershell
npm run --silent cli -- dashboard --demo
```

Mock data is stored in:

```text
fixtures\audit\sessions
```

## Seed a populated dashboard from the demo scenarios

To fill the dashboard without pasting anything by hand, replay the three
scenarios in `demo\` through the real plugin with the recorder attached:

```powershell
npm run build
npm run telemetry:demo
npm run dashboard
```

The first command enables local telemetry, points it at `.telemetry-demo\` in
the repository, and records 27 sessions containing 31 reviewed pastes across an
eight-day range. The mix covers evidence added until the score reaches 100%,
partial captures sent with caution, named files attached on a rescore, failed
host sends that are re-offered, kept original prompts, cancelled reviews,
sessions holding more than one paste, and one interrupted recording so the
data-health view has a real unclosed producer to explain.

These are real recordings. Classification, reduction, Evidence Coverage, gate
decisions and token counts are produced by the shipped engine reading the demo
files. Three things are staged, and the command states each one when it
finishes:

- the choices a person would otherwise make by hand: which paste is sent, which
  evidence is attached, and which button is clicked;
- model advice, because there is no host model catalog offline, so its proposals
  say they come from a scripted selector in their own reasons;
- the recording timestamps, shifted by a constant per session so the sessions
  land on the requested date range instead of all landing in the minute the
  command ran. Durations, ordering, causality and every measured value are
  exactly as the engine produced them.

Options: `--from` and `--to` to choose the date range (default `2026-09-21` to
`2026-09-28`; anything scheduled in the future is skipped), `--audit-root
<absolute path>` to write elsewhere, `--force` to replace existing seeded
recordings, and `--keep-config` to leave `telemetry.json` untouched and print an
explicit `--audit-root` dashboard command instead.

To undo:

```powershell
npm run --silent cli -- telemetry disable
Remove-Item -Recurse -Force .telemetry-demo
```

If the command backed up an existing configuration it prints that path; restore
it over `telemetry.json` to return to your previous setup.

## Disable telemetry

```powershell
npm run --silent cli -- telemetry disable
```

Restart the host after disabling telemetry.

## Troubleshooting an empty dashboard

The plugin and the dashboard both resolve the audit root through the same
`telemetry.json`, so by default they always agree. One case can break that
agreement: the legacy `CONTEXT_OVERFLOW_AUDIT_ROOT` environment variable
overrides the saved configuration, and it is read separately in each process.
If it is exported into the Copilot host but not into the shell running the
dashboard (or the reverse), the two resolve to different roots and the
dashboard reports an empty population with no error, because each path is
valid on its own. Check both processes with:

```powershell
npm run --silent cli -- telemetry status
$env:CONTEXT_OVERFLOW_AUDIT_ROOT
```

Prefer `telemetry setup` over the environment variable, and unset the variable
unless you export it globally. If telemetry fails to start inside the host, it
is reported there as a Copilot host log line at error level
(`[invalid-telemetry-config]` or `[audit-unavailable]`) and capture is disabled
without interrupting the paste workflow; the dashboard itself cannot
distinguish that from a genuinely empty population.

## Current scope

- Production capture covers the automatic-paste flow.
- Configured MCP review and isolated handoff are not yet instrumented.
- Telemetry is local and optional.
- Source contents, prompts, responses, paths, filenames, and credentials are
  not stored in the audit files.
- Missing-evidence entries include bounded assessment descriptions and up to
  two suggested next-evidence items.
- Every assessment revision stores all seven CQ outcomes and hit flags plus the
  bounded workflow-classification reason.
- Every pipeline preparation also stores its Evidence Coverage v2 report: the
  scored profile (`ci-failure` or `bug-fix`), the score, verdict, action,
  thresholds, per-parameter status and weights, the IDs of any failed mandatory
  gate, the evaluated evidence-set counts, and the report digest bound to the
  reviewed identity. Parameter findings and next actions quote the user's own
  evidence and are never stored.
- Write gates additionally store the exact Evidence Coverage report they
  enforced, so a withheld action can be explained by the score that withheld it.
  A gate can never record unrestricted permission alongside a verdict that is
  not sufficient.
- A preparation recorded before Evidence Coverage existed stays readable and is
  reported as unscored. An absent measurement is never counted as a low score.
- Model-selection assessments and explicit accept/reject outcomes are stored
  separately from context approval and prompt submission.
