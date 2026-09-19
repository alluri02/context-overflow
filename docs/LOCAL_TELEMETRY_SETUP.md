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
- Model-selection assessments and explicit accept/reject outcomes are stored
  separately from context approval and prompt submission.
