# Install and Use Context Overflow with GitHub Copilot

Context Overflow is a private local Agent Plugins 1.0 integration. It can run in
GitHub Copilot CLI and in GitHub Copilot Desktop builds that use the Agency
Copilot engine. It is not published to a public marketplace.

## Prerequisites

- Windows or Linux. The bundle does not currently claim macOS support.
- Node.js 24.13.1 or newer in the 24.x line.
- npm 11.8 or newer in the 11.x line.
- GitHub Copilot CLI for CLI use.
- GitHub Copilot Desktop with Agency mode and the `agency` command for the
  Desktop flow.

From the repository root, install dependencies and build the distributable:

```powershell
npm ci
npm run build
$plugin = (Resolve-Path .\dist\context-overflow).Path
```

Install `dist\context-overflow`, not the source directory. The bundle contains
the runtime, MCP server, skill, canvas extension, manifests, and notices and does
not need `node_modules` at runtime.

## Option A: GitHub Copilot CLI

Add the repository's local development marketplace and install the plugin:

```powershell
copilot --no-auto-update plugin marketplace add .
copilot --no-auto-update plugin install context-overflow@context-overflow-local
copilot --no-auto-update plugin list
```

After rebuilding, run the install command again before starting a new Copilot
session. The installed copy is not assumed to update itself.

## Option B: GitHub Copilot Desktop

You can simply click **Customize** inside Github Copilot and toggle on `context-overflow`. If that doesn't work even after following the above steps, try the steps given below.

Desktop's Agency engine has a separate plugin inventory. Install the built
artifact into that inventory:

```powershell
$plugin = (Resolve-Path .\dist\context-overflow).Path
agency --no-aec plugin install "local:$plugin" --engine copilot --cache-policy skip --fetch-mode foreground --update-check-ttl 0
agency --no-aec plugin list --engine copilot
```

Agency currently does not project a plugin's `com.github.copilot` directory into
Desktop's extension catalog. Add this user-scoped development bridge so Desktop
can discover the interception hook and canvases:

```powershell
$extension = Join-Path $HOME '.copilot\extensions\context-overflow'
$entrypoint = Join-Path $plugin 'com.github.copilot\extensions\context-overflow\extension.mjs'
New-Item -ItemType Directory -Force $extension | Out-Null
$entrypointUri = ([Uri]$entrypoint).AbsoluteUri
"import `"$entrypointUri`";" | Set-Content (Join-Path $extension 'extension.mjs') -Encoding utf8
```

The bridge points at the current build in `dist`, so keep the checkout at that
location. Recreate the bridge if the repository moves.

Close every GitHub Copilot Desktop process and reopen the application after the
first install or any extension rebuild:

```powershell
Get-Process -Name github -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process "$env:LOCALAPPDATA\Programs\GitHub Copilot\github.exe"
```

## Model review in the final canvas

The joined extension now shows **Model fit after 7 context checks** in the automatic
paste canvas and configured review canvas. It runs after CQ-01–CQ-07 on the exact
suggested prompt (or the exact edited draft when refreshed). It is not an eighth
context signal and does not change evidence scores or approval gates.

- **Current host model** comes from the customer's joined Copilot session, never
  from the isolated evaluation worker. Unknown metadata is shown as unavailable.
- **Suggested model** and the **reasons for the change** are evaluated purely from
  the resultant/suggested prompt itself. Model advice has no dependency on the
  evidence-sufficiency gate: a missing-evidence or blocked context state never
  suppresses, forces, or changes the recommendation.
- **Estimated AI inference cost (AIC)** shows the approximate cost reduced by using
  the resultant prompt instead of the original, at the current model's editorial
  rate (USD per 1,000,000 tokens). This is an estimate from a versioned local
  table, not a live, measured, or vendor-quoted/billed price.
- The full host model catalog (including provider-qualified and disabled entries)
  is still read and validated for acceptance, but is no longer shown in the card
  itself; the visible card only shows current model, suggested model, reasons,
  and the AIC line to keep it focused.
- **Accept model suggestion** rechecks the bound review and host metadata, then
  requests that stored suggestion through the joined host. Acceptance is reported
  only when the RPC and a subsequent current-model read confirm it. It does **not**
  approve a receipt, send a prompt, or invoke an agent.
- **Reject suggestion** records rejection in that canvas and leaves the model
  unchanged. Prompt continuation/approval remains a separate existing action.
- Editing invalidates advice immediately. Use **Refresh model advice/review**
  for the current draft; refresh does not rescore evidence. Rescoring/evidence
  changes require fresh advice. Host changes are checked on refresh/accept, not
  continuously monitored.

No switching is automatic. If the host queues a switch, requests compaction
confirmation, fails, or times out, the canvas reports **unconfirmed** and does not
retry. Check the host's own selector before proceeding. Model metadata and switch
APIs are experimental; unsupported hosts degrade without substituting another
session. Virtual current IDs such as `auto` are not claimed to identify the actual
backend model.

Task fit and capacities are versioned editorial policy, not vendor guarantees.
Tokens are estimates for the selected prompt, not measured usage or total session
capacity; history, system instructions, tools, and output are excluded. Local
synthetic validation does not prove live-host compatibility. See the
[validation record](validation/MODEL-SELECTION-M2-M5.md) for release limits.

Rebuild and reinstall using the instructions above to update an installed copy.
The development checks do not reinstall or restart a customer's running session.

## Optional configured-file workflow

Automatic paste review uses session-local storage and does not require a config
file. The configured-file skill and MCP tools do require one.

Create a private local configuration outside the plugin directory. All source
paths are relative to the pinned workspace, and the store should be a dedicated
local directory with an existing parent:

```json
{
  "schemaVersion": 1,
  "workspace": "C:\\work\\diagnostics",
  "store": "C:\\work\\context-state\\case-a",
  "sources": [
    { "id": "build", "path": "build.log" },
    { "id": "tests", "path": "test-output.tap" }
  ],
  "allowContentTools": false
}
```

Point Context Overflow at it before launching the host:

```powershell
$config = 'C:\work\context-config.json'
$env:CONTEXT_OVERFLOW_CONFIG = $config
[Environment]::SetEnvironmentVariable('CONTEXT_OVERFLOW_CONFIG', $config, 'User')
```

An already-running VS Code, terminal, Agency, or Desktop process keeps its old
environment. Either launch from the terminal where the process variable is set,
or refresh it from the user environment before starting Desktop:

```powershell
$env:CONTEXT_OVERFLOW_CONFIG = [Environment]::GetEnvironmentVariable('CONTEXT_OVERFLOW_CONFIG', 'User')
Get-Process -Name github -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process "$env:LOCALAPPDATA\Programs\GitHub Copilot\github.exe"
```

The config allowlist grants access only to the selected local files. Keep the
workspace and state directory private: original snapshots and approval journals
are local but are not encrypted or redacted.

## Use automatic paste review

1. Open a new GitHub Copilot conversation.
2. Paste at least 40 lines of recognized test output, build output, stack trace,
   log, source, diff, or issue evidence with your task.
3. Context Overflow withholds the large paste before model processing and opens
   the **Context Overflow paste review** canvas.
4. Review the sufficiency score, selected context action, token estimate, missing
   evidence, and editable **Suggested reduced prompt**.
5. Choose **Go ahead with original prompt**, **Use edited prompt and rescore**, or
   **Go ahead with edited prompt**.

Type `@` or choose **Add evidence** to add more context to the edited prompt:

- **Attach files** works like Copilot's "+". Pick several files from the
  session's workspace folder at once (dependency and VCS folders are skipped),
  or choose **Upload from this computer…** for files elsewhere; uploads are
  copied into the session folder, as "+" does. Every file becomes an attachment
  chip. Source and config files are attached unchanged; logs, test output and
  other text are attached as their reduced copy. Attached files count as
  supplied evidence, including for the named-file check, once you rescore.
- **Add terminal output** inserts a pasted terminal capture inline.

Rescoring opens a fresh local evidence review; going ahead sends exactly the
text currently shown in the editor together with the attachments scored by the
latest rescore. Change the attachments and the panel asks you to rescore first.
The local canonical receipt still retains source provenance and reversible
omissions.
The reduced prompt stays focused on the supplied evidence; missing evidence is
shown in the canvas and enforced by the local gate. While the canvas awaits a
decision, the turn Copilot starts for the intercepted prompt is stopped, prompts
typed in chat are held rather than forwarded, and every tool call is denied.
Only the exact prompt sent from the panel is released; later pastes are reviewed
again. Closing a pending canvas cancels the paste without sending it.

Ordinary prose and unrecognized text continue normally. If a large paste is
converted by Copilot into a `pasted-text-<uuid>.txt` attachment, Context Overflow
reads only that session-owned UTF-8 attachment. The reference may sit anywhere on
a line, and text typed around it becomes the task; a reference in an unrecognized
shape is withheld rather than passed through. If you also attached a source file
with "+" and pasted its content, CQ-01 replaces the pasted copy with the file name
and line range, so the model reads the attached file instead of a duplicate.

## Use configured sources

With `CONTEXT_OVERFLOW_CONFIG` set, invoke the skill in Copilot:

```text
/context-overflow:prepare-context Prepare source IDs build and tests for: Diagnose the authentication test failure.
```

The configured flow prepares a provenance-rich local case and opens the review
canvas. Inspect the receipt and omissions, add evidence or restore content when
needed, then approve the exact current payload. Approval is separate from
readiness and is invalidated when evidence or preparation changes.

Useful MCP operations include `context_sources`, `context_prepare`,
`context_prepare_scoped`, `context_receipt`, `context_freshness`,
`context_inspect`, `context_restore`, `context_reprepare`, `context_revoke`, and
`context_handoff`. Content-returning retrieval is disabled unless
`allowContentTools` is explicitly set to `true`.

## Update the development install

After pulling or editing code:

```powershell
npm ci
npm run build
agency --no-aec plugin install "local:$plugin" --engine copilot --cache-policy skip --fetch-mode foreground --update-check-ttl 0
```

For Copilot CLI, repeat its `plugin install` command. Then fully restart the host.
Recreate `$plugin` with `Resolve-Path` first if this is a new terminal.

## Troubleshooting

### The automatic canvas does not open

- Confirm `npm run build` succeeded.
- Confirm `$HOME\.copilot\extensions\context-overflow\extension.mjs` imports the
  built extension using an absolute `file:///` URI.
- Fully stop and restart all GitHub Copilot Desktop processes.
- Use a recognized developer artifact with at least 40 physical lines.

### The skill or MCP tools are missing

- Run `agency --no-aec plugin list --engine copilot` for Desktop or
  `copilot --no-auto-update plugin list` for Copilot CLI.
- Reinstall the built artifact, not the source tree.
- Confirm the host process inherited `CONTEXT_OVERFLOW_CONFIG` for configured
  source operations.

### Configuration fails

- Use absolute local paths for `workspace` and `store`.
- Keep configured source paths relative to `workspace`.
- Do not use symlinks, junctions, traversal, URLs, globs, network shares, or
  special files.
- Give independent concurrent cases separate store directories.

### A rebuilt plugin still behaves like the old version

Reinstall it in the correct host inventory and fully restart the host. Copilot
CLI and Desktop/Agency do not share an inventory, and an installed copy is not
assumed to refresh automatically.

For the full security and tool-boundary reference, see `PLUGIN.md` in the
repository root.