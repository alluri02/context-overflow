# Local Copilot / Agency plugin

This is a private, local **Agent Plugins 1.0 built-artifact** integration. It
wraps the same intake, classifiers, evidence, reducer, retrieval and review code
as the CLI. The repository includes a local development marketplace; there is no
hosted service, public marketplace publication or automatic target-code editing.

The packaged Copilot extension intercepts submitted developer artifacts containing
at least 40 physical lines in `onUserPromptSubmitted`, before the transformed
prompt is persisted or sent to the model. This includes long text that the app
materializes as a session-owned `pasted-text-<uuid>.txt` attachment. It stores the
original in the current session's private workspace, replaces the model-facing
turn with a bounded receipt, and opens an app-native review canvas. This
pre-submit boundary is what makes real context reduction possible; content read
by the model through another path cannot be retroactively removed.

## Build and install the artifact, not the source folder

Prerequisites: Node **24.13.1+ in the 24.x line** and npm **11.8+ in the 11.x line**
for building; Node 24 plus the selected installed host for runtime. Run:

```powershell
npm ci
npm run build
```

The complete distributable is `dist\context-overflow`. It contains the root
Agent Plugins manifests, `runtime`, `client`, `skills`, the Copilot extension
under `com.github.copilot\extensions\context-overflow`, and license notices. It
needs neither checkout sources nor `node_modules` nor an npm install at first
tool call. CI also uploads this directory as a private workflow artifact.

The Copilot extension source intentionally lives under
`apps\plugin\copilot-extension\context-overflow`, outside the host's
`.github\extensions` auto-discovery path. A clean source worktree does not contain
the generated runtime, so auto-loading the source extension there would shadow an
installed plugin and fail before tools could run. Build and install the complete
artifact instead; the bundle places the same extension under its required
`com.github.copilot\extensions` path.

For local Copilot development, run from the repository root:

```powershell
$env:CONTEXT_OVERFLOW_CONFIG = 'C:\work\context-config.json'
copilot --no-auto-update plugin marketplace add .
copilot --no-auto-update plugin install context-overflow@context-overflow-local
copilot --no-auto-update plugin list
```

GitHub Copilot Desktop builds that enable Agency mode run their sessions through
Agency's Copilot engine, which has a separate plugin inventory. Install the same
built artifact there to expose its MCP server and skill:

```powershell
$plugin = (Resolve-Path .\dist\context-overflow).Path
agency --no-aec plugin install "local:$plugin" --engine copilot --cache-policy skip --fetch-mode foreground --update-check-ttl 0
agency --no-aec plugin list --engine copilot
```

Agency does not currently project a plugin's `com.github.copilot` directory into
Desktop's extension catalog. Add a user-scoped development bridge so Desktop can
discover the app-native hooks and canvases:

```powershell
$extension = Join-Path $HOME '.copilot\extensions\context-overflow'
$entrypoint = Join-Path $plugin 'com.github.copilot\extensions\context-overflow\extension.mjs'
New-Item -ItemType Directory -Force $extension | Out-Null
$entrypointUri = ([Uri]$entrypoint).AbsoluteUri
"import `"$entrypointUri`";" | Set-Content (Join-Path $extension 'extension.mjs') -Encoding utf8
```

Persist `CONTEXT_OVERFLOW_CONFIG` for desktop launches that do not inherit the
current terminal environment:

```powershell
[Environment]::SetEnvironmentVariable('CONTEXT_OVERFLOW_CONFIG', 'C:\work\context-config.json', 'User')
```

Enable the local production audit trail once with the packaged CLI:

```powershell
node .\dist\context-overflow\runtime\cli.mjs telemetry setup
```

The command creates:

```text
%LOCALAPPDATA%\ContextOverflow\telemetry.json
%LOCALAPPDATA%\ContextOverflow\telemetry\
```

For Agency Copilot:

```powershell
node .\dist\context-overflow\runtime\cli.mjs telemetry setup --host agency-copilot
```

Use `--audit-root <absolute-directory>` to select another private local root.
Restart the host after setup. The extension loads the configuration
automatically and writes append-only `.session` metadata. It records the
pipeline's bounded `ContextAssessment` metrics projection together with offer,
decision, gate, and prepared-context submission events. It does not store
source text, prompts, responses, or source paths. Missing-evidence records retain
bounded assessment descriptions and up to two suggested next-evidence items so
the session detail remains actionable. Each revision retains all seven CQ
evaluation outcomes and hit flags plus a bounded workflow-classification reason.
The post-context model-selection result is recorded separately with its exact
prompt/review binding, current and recommended model IDs, bounded eligibility
and reason data, input-token estimate, and explicit accept/reject/confirmation
outcome. Recording is optional and failures never weaken or block the plugin's
existing review and permission behavior.

Inspect or disable the setting with:

```powershell
node .\dist\context-overflow\runtime\cli.mjs telemetry status
node .\dist\context-overflow\runtime\cli.mjs telemetry disable
```

Inspect the resulting records in another terminal:

```powershell
npm run dashboard
```

The dashboard reads the enabled user-local telemetry configuration by default.
Use `dashboard --demo` for mock data or `dashboard --audit-root
<absolute-directory>` to inspect another root.

The current production writer covers the automatic-paste extension flow.
Configured MCP review and isolated handoff are not yet recorded and therefore
must not be interpreted as zero usage in the dashboard.

An already-open terminal or VS Code process does not refresh its environment
from the user profile. When launching Desktop from that process, set the current
process value explicitly before `Start-Process`:

```powershell
$env:CONTEXT_OVERFLOW_CONFIG = [Environment]::GetEnvironmentVariable('CONTEXT_OVERFLOW_CONFIG', 'User')
Get-Process -Name github -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process "$env:LOCALAPPDATA\Programs\GitHub Copilot\github.exe"
```

Close all GitHub Copilot app processes and restart the app after setting
`CONTEXT_OVERFLOW_CONFIG`, because extension and MCP children inherit the app
environment. After rebuilding, run the same marketplace install command again
and restart rather than assuming an installed copy updates itself. The
repository-local marketplace is for development only and is not a public
publication.

Agency Copilot uses the same artifact:

```powershell
$env:CONTEXT_OVERFLOW_CONFIG = 'C:\work\context-config.json'
agency --no-aec plugin install 'local:C:\tools\context-overflow' --engine copilot --cache-policy skip --fetch-mode foreground --update-check-ttl 0
agency --no-aec plugin list --engine copilot
```

Alternatively, explicitly load it with
`agency copilot --plugin 'local:C:\tools\context-overflow'`.
Agency's `local:` form uses the directory directly. Normal outer-host permissions,
authentication and enterprise policies still apply. The plugin never grants
`--allow-all-tools`. Installing/configuring a user's real host is a user-driven
step; automated smoke installs use isolated disposable host homes only.

On Linux use native absolute paths and the same marketplace commands after
`export CONTEXT_OVERFLOW_CONFIG=/home/me/context/config.json`. Windows and Linux
are the supported/tested bundle platforms; macOS is not claimed.

## Owner-selected files and stable writable state

Create an ordinary directory for the configuration and an existing ordinary
parent for the store. The example below is illustrative; replace its paths.
Configuration is bounded to 32 KiB, read once at MCP startup, and never edited by
a tool:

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

The environment variable above is an **application-defined configuration
selector**, not a host interpolation variable. Export it before launching the
host; the MCP child reads it directly. There is deliberately no inferred CWD,
workspace, source, case store, executable or model default. Missing configuration
fails with setup guidance. Host/root changes therefore do not silently relocate
or lose cases.

The allowlist maps user-chosen IDs to relative files under the pinned workspace.
Tools accept IDs, not arbitrary paths, URLs, globs or commands. Absolute,
traversing, redirected/junction/symlink and special-file source paths are refused.
Opened file identity, size and timestamps are checked around the bounded read.
Byte limits and UTF-8/source identity rules are shared with the CLI. MCP source
locators preserve the exact configured relative path.

The store must be a dedicated ordinary local directory **outside the installed
plugin tree**, with an existing parent. It is created only by explicit preparation,
not by receipt/status queries. Existing store path/CAS/digest checks are unchanged.
Keep its private permissions/ACLs; original snapshots and approvals are not
encrypted or redacted. The boundary assumes an owner-controlled local filesystem,
not a malicious same-user process that replaces files, rewrites approval journals,
automates human adapters or rolls back the whole store.

**One active review per store.** Prepare/open/reopen supersede prior approval;
restore/reprepare require a new decision, even for identical bytes. Use separate
configurations/stores for independent concurrent cases. Restarting the MCP server
and reading a saved anchor are read-only. Closing its preview is not revocation.
Starting another preview is an explicit new review.

## Skill, receipt and real approval

### Automatic app paste workflow

When an enabled extension sees recognized test output, build output, stack
traces, plain or structured logs (including compact `l`/`@l` level fields),
source, diffs, or issue evidence that is at least 40 lines or
roughly 1,000 estimated tokens (ceil of UTF-8 bytes divided by four), it prepares
the paste as a session-local source without requiring `CONTEXT_OVERFLOW_CONFIG`.
Ordinary long prose continues normally. If Copilot converted the paste into an
attachment, the extension accepts only an ordinary UTF-8
`pasted-text-<uuid>.txt` file from the current session's private attachment
directory. The attachment reference may sit anywhere on a line, and text typed
around it becomes the task; a reference in an unrecognized shape is withheld
rather than passed through. If the paste also contains a whole copy of a source
or config file you attached with "+" (a copied attachment or an in-place
workspace file), CQ-01 records the exact match and the reduced prompt names the
file and its line range, for example `[total.ts lines 1-3: identical to the
attached file …; pasted copy omitted.]`, instead of repeating it. Rescoring keeps
those references, and a copy added through "@ Add evidence" becomes one too.
Files attached with **Attach files** in the panel (picked from the session
workspace or uploaded) behave like "+": source and config files are sent
unchanged as attachments of the approved prompt, logs and other text are sent as
their reduced copy, and both count as supplied sources when rescored.
Logs, test output and other diagnostic files stay inline so they can be reduced,
and files that were not attached, or whose pasted copy differs, are left as
pasted. Canvas ID `context-overflow-paste-review` opens
automatically and displays the evidence score, readiness, missing classes,
named-but-absent files, the original-to-prepared token estimate, deterministic
CQ-01 through CQ-07 findings, and bounded next steps derived from missing
evidence requirements.

The canvas asks one question with two choices:

- **Update evidence** accepts up to 1 MiB of additional text directly in the
  loopback canvas, adds it as a distinct source, and produces a fresh score and
  binding without exposing those bytes to the outer conversation first.
- **Go ahead with this evidence** sends only the prepared payload to the current
  Copilot conversation. Partial and insufficient cases include a warning in the
  model-facing prompt and in the write-gate context, but normal coding actions,
  including file changes, remain available under that caution.

Until Go ahead is selected, the extension denies durable tools. Closing the panel
while it is waiting records cancellation and sends no source or prepared payload.
The Go ahead decision applies only to the generated agent turn; when that turn
becomes idle, the session-local automatic gate is completed and the canvas
closes. The automatic decision is separate from the stronger journal approval
required by `context_handoff`.

### Configured-file skill and isolated handoff

In the GitHub Copilot app, invoke the loaded skill as
`/context-overflow:prepare-context`, then ask it to prepare selected source IDs
for the separate task. Preparation returns only receipt metadata; it does not
return the full payload, originals, source paths, root or diagnostic document.

| Tool | Boundary |
| --- | --- |
| `context_sources` | List configured IDs/capabilities without reading content or creating state |
| `context_prepare` | Explicit shared preparation plus a new pending review |
| `context_prepare_scoped` | Explicit UTF-16 ranges from configured sources; excluded bytes remain retrievable and the receipt retains the sufficiency score |
| `context_open_review` | Browser fallback that explicitly starts/reopens a loopback preview; returns URL and new receipt, never approval |
| `context_receipt` | Read-only current bounded receipt, binding and user decision |
| `context_freshness` | Read-only exact-hash comparison with configured sources; returns match status and the canonical sufficiency-scored receipt |
| `context_inspect` | Read-only paginated evidence/provenance/omission/warning metadata |
| `context_retrieve` | Opt-in, explicitly selected bounded content page; disabled by default |
| `context_restore` | Restore an exact omitted transformation; new case/review, fresh decision required |
| `context_reprepare` | Retain restoration choices while invalidating prior approval |
| `context_revoke` | Explicit invalidation; cannot retract an in-flight transmitted prompt |
| `context_handoff` | Verify the human decision, send only approved context to a fresh tool-denied session, and return an answer receipt grounding the answer's claims in the approved bytes |

The preferred app flow opens canvas ID `context-overflow-review` with only the
`anchorCaseHandle` returned by `context_prepare`. The panel reports its evidence
score to the app chrome beside the title, as `Sufficiency <percent>% <verdict>`,
so the headline verdict is readable before the panel is opened and the panel
itself carries the requirement-by-requirement detail behind that number. Adding
evidence creates a fresh prepared case, so opening the review for the new anchor
reports the updated score. The canvas exposes no
agent-callable actions. Its file picker is operated by the human and sends only
the explicitly selected bytes to the same-origin loopback server; adding evidence
creates a fresh prepared case under the stable anchor and invalidates prior
approval. Each embedded canvas URL also carries a fresh high-entropy local
capability, so another origin cannot guess and frame the approval document. If
the canvas is unavailable, use `context_open_review` and open its exact
`http://127.0.0.1:<port>` URL yourself. That tool also returns a `label` holding
the same `Sufficiency <percent>% · <verdict>` text, so the URL can be shown as a
single clickable link that carries the score instead of a bare port number. The
label is link text, not a decision: clicking it still only opens a review.

Inspect sources, evidence, omissions, framing, counts and warnings; restore if
needed; click **Approve** only for the desired current payload. Existing
Host/Origin/CSRF, loopback, safe-rendering and readiness protections apply
unchanged to packaged assets. There is no MCP approve tool, `--yes`, writable
approval flag or automated browser approval. An agent opening the canvas or URL
is not a human decision.

The packaged Copilot extension also installs a pre-tool evidence gate. It becomes
active after an automatic paste, the slash command, a Context Overflow MCP call,
or the configured-file review canvas is opened. While an automatic paste awaits a
decision, every tool call is denied, the turn the host starts for the intercepted
prompt is aborted, and prompts typed in chat are held rather than forwarded. A
`pasted-text-<uuid>.txt` attachment that was intercepted or withheld stays
unreadable to the model afterwards; its content reaches the model only through
the prompt sent from the panel. Only that exact prompt is released during the
approved turn, and a later paste is reviewed again. A hook failure withholds a
paste instead of letting it through, including a paste that arrives before the
extension has joined the session. After Go ahead, file writes, repository
mutations, canvas/browser actions, shell commands not proven read-only, unknown
tools, and scripted calls to decision/evidence endpoints follow the recorded
verdict: incomplete evidence adds a caution and sufficient evidence preserves the
host's normal permission flow.
Configured-file cases retain their existing insufficient/partial/sufficient
enforcement. An explicitly revoked or otherwise missing receipt releases stale
session-local activation; configuration, integrity, and store failures still
deny. The gate is not an OS sandbox; automatic state is persisted in the session
workspace, while configured-file activation is session-local.

After the user decides, `context_receipt` obtains the current binding without
resetting it. Handoff requires the independently saved anchor, complete current
binding and decision ID. `consumeApprovedReview` checks readiness, case/package/
payload digests, both preparation epochs, generation/revision and the real journal
decision before provider startup and again immediately before the send boundary.
Configured local sources are also securely reread and exact-hash checked before
handoff. A mismatch or unavailable source invalidates the approval and requires
fresh preparation and review; timestamp differences alone never imply staleness.
Only its frozen `preparedText` is sent, byte-for-byte; no originals, roots,
diagnostics, history, attachments or caller-added prompt are appended.

Content retrieval is deliberately separate. Setting `allowContentTools: true`
and restarting explicitly authorizes reading selected pages **into the outer
assistant conversation**, not approval to hand off originals. Use private
preview/CLI inspection instead if those bytes should stay out of that conversation.
`display-escaped` output escapes terminal/bidi controls; `base64` pages preserve
exact UTF-8 bytes. Ranges/hashes/lengths describe exact original content; follow
`nextOffset` for scalar-safe pagination.

## Explicit fresh Copilot handoff

Add this optional section to the owner-controlled configuration, using the
**actual installed Copilot native executable**, not `agency`, PowerShell or an
npm `.cmd`/`.ps1` shim. A genuine Node `.js` CLI entry is also supported.

```json
{
  "copilot": {
    "cliPath": "C:\\tools\\copilot\\copilot.exe",
    "model": "gpt-5.4",
    "timeoutMs": 120000
  }
}
```

This is a partial example to add to the earlier object, not a complete config.
Choose a concrete model your account supports; `"auto"` is rejected. No model,
provider or executable can be supplied through tool arguments. A missing section
leaves preparation/review usable and handoff explicitly unavailable.

The adapter uses pinned **`@github/copilot-sdk` 1.0.13**, protocol **3**, through a
private SDK worker and a newly spawned stdio Copilot process. It uses
`CopilotClient({mode:"empty"})`, a new `createSession` (never resume/join), new
empty working/home/cache directories, replacement static system instructions,
disabled repository/config/instruction discovery, file hooks, skills, plugins,
MCP servers, memory, session-store retrieval, remote sessions and host git
operations. It supplies an empty tool allowlist, source-qualified exclusions and
an always-reject permission handler.

Before requesting any approved bytes, it requires the runtime to acknowledge
zero installed plugin hooks, the exact selected model, and an initialized empty
current tool set. Unsupported RPCs, unknown tool sets or model differences fail
closed. Tool attempts, unexpected model changes, additional assistant turns and
provider errors abort rather than become successful results. It does not execute
target-code-changing tools. This is provider-enforced capability isolation, not
an OS sandbox or a cryptographic guarantee against the trusted installed host.

**Authentication limitation:** SDK empty mode disables the shared Copilot
keychain. This integration requires the CLI's documented **`gh` authentication
fallback** and verifies `authType: "gh-cli"`. Authenticate `gh` yourself using its
supported login flow and confirm Copilot entitlement/model access. The worker
preserves OS/gh configuration *locations* but never reads, copies or logs token/
keychain/config credential contents. It drops token/provider overrides,
`NODE_OPTIONS`, old Copilot paths, outer Agency environment and this plugin's
configuration from the inner runtime. Keychain-only or Agency-only sign-in is
not claimed to survive this strict isolation. Authentication failure never falls
back to the original home or another provider. Managed policies are not disabled
or overridden.

The full-operation deadline covers startup, preflight, approval consumption,
send and response. Cancellation propagates from MCP/CLI, requests abort and
force-stops only the SDK-owned runtime, with a bounded worker cleanup interval.
Temporary per-call state is removed after shutdown. A crash/power loss can leave
private temporary state; there is no universal secure-erasure claim. Cancellation
cannot unsend already authorized bytes. Completed local mutations are not
transactionally rolled back on cancellation.

The application issues one send and performs no automatic retries or model
fallback. Native provider transport behavior is not a metering guarantee; no
claim of an exact premium-request count is made. Returned text is the complete
bounded assistant-message text (complete indexed chunks concatenated without inserted separators), not hidden
reasoning or raw diagnostic events. Provider text and streaming output are
bounded to 64 KiB. Oversize/error outputs fail, never truncate into success. Raw
SDK/CLI stdout/stderr stays inside the worker; no sensitive diagnostics are
forwarded. Receipt token counts remain explicitly labeled byte estimates, not
actual provider usage.

The optional measured transport also accepts input/output/cache counts from one
attributed `assistant.usage` event, matching the final answer's `apiCallId` and
deduplicating only identical event replays. Session totals, billing fields and
ambiguous events are never added to those counts. Absent cache counts remain
null; absent input/output or attribution makes usage unavailable. SDK API-call
duration is not inference-only latency and is not relabeled as such.

Receipts additionally expose the deterministic evidence sufficiency score and the
two-outcome evidence gate, with their inputs, reasons and uncertainty. The gate
grants no approval, selects no model, and never changes the exact model
configured for handoff.

### Answer receipt

Every handoff result also carries a `grounding` block. The isolated session
receives the frozen approved `preparedText` and nothing else, so each claim the
answer quotes is resolved byte-exactly against those same approved bytes. A quote
that resolves is `supported`; one that does not resolve was produced rather than
read, and is reported as `unsupported` with `absent-from-approved-context` or
`occurrence-not-reached`. Resolution uses the identical non-overlapping
occurrence lookup the evaluation harness uses, so a product answer and a bundled
fixture are checked the same way.

Status is `grounded`, `ungrounded`, `uncited` or `unstructured`. Only
`ungrounded` asserts that an answer quoted something it was never shown;
`uncited` and `unstructured` are honest abstentions meaning the answer made no
checkable claim, and neither is reported as grounded. Unsupported quotes are
echoed as a truncated `quotePreview`, never as the exact cited bytes.

This runs with no oracle, fixture or expected answer, which is why it works on
unseen cases. It is byte-level traceability, **not** a correctness judgement, a
confidence score, or a guarantee that a grounded answer is right. To obtain
checkable claims, ask for structured citations through the existing
`context_prepare` `request` parameter; `preparedText` itself is never rewritten,
because it is hashed and human-approved.

## Separate paired evaluation CLI

The built CLI includes `eval`; its default one-command synthetic comparison is
entirely offline. See [EVALUATION.md](EVALUATION.md) for fixture provenance,
evidence/retrieval gates, estimated versus actual metrics, rubric limitations,
local content-free telemetry and the separate explicitly capped live-consent
boundary. There is no MCP evaluation tool or arbitrary-file approval shortcut.
Normal `context_handoff` and CLI `handoff` still require their current exact
human review decision; evaluation never creates one.

## Original CLI fallback

All original commands remain in the self-contained `runtime\cli.mjs`:

```powershell
node 'C:\tools\context-overflow\runtime\cli.mjs' --help
node 'C:\tools\context-overflow\runtime\cli.mjs' prep --store 'C:\work\context-state\case-a' --intent diagnose --source-id build 'C:\work\diagnostics\build.log'
node 'C:\tools\context-overflow\runtime\cli.mjs' preview --store 'C:\work\context-state\case-a' --case 'blob:sha256:<saved-anchor>'
```

Save the anchor independently. The CLI's existing `review approve` requires real
interactive stdin/stderr and the exact typed phrase; piped answers and `--yes`
are refused. After a real decision, save the current bounded JSON receipt:

```powershell
node 'C:\tools\context-overflow\runtime\cli.mjs' review inspect --store 'C:\work\context-state\case-a' --case 'blob:sha256:<saved-anchor>' --json > 'C:\work\approved-receipt.json'
node 'C:\tools\context-overflow\runtime\cli.mjs' handoff --config 'C:\work\context-config.json' --anchor 'blob:sha256:<saved-anchor>' --receipt 'C:\work\approved-receipt.json'
```

Use a UTF-8-preserving shell (PowerShell 7.4+ for native redirection). The saved
receipt is an expected binding, **not** an authorization token by itself: editing
it cannot manufacture a journal decision. `handoff` accepts no extra prompt,
automatic approval or shell interpolation. CLI `ingest`, `extract`, `prep --json`
and exact retrieval retain their original local raw-output contracts; do not
dump those into an assistant conversation as a plugin shortcut.

## Bounds, compatibility and distribution decisions

Source bounds remain 1 MiB/source, 4 MiB combined, 32 sources. MCP arguments are
at most 32 KiB, stdio buffering 64 KiB, encoded results 256 KiB, ledger pages
25/default and 100/maximum, text pages 8192/default and 16384/maximum UTF-16 units.
One tool operation runs at a time; additional calls get an explicit busy error,
not an unbounded queue. Original prepared payloads up to 8 MiB use worker IPC and
SDK stdio, never process command-line arguments.

The bundle uses **Agent Plugins 1.0**: root `plugin.json` and `mcp.json` use the
1.0 schemas, the skill remains under `skills`, and Copilot-specific canvas/hook
wiring is packaged under
`com.github.copilot\extensions\context-overflow`. Root `agency.json` remains
separate Agency marketplace metadata. `${PLUGIN_ROOT}` resolves the bundled MCP
launcher; `${PLUGIN_DATA}` is not assumed. There is no duplicate plugin manifest
or `.claude-plugin` directory and no claim of Claude support.

Host loader smoke checks are separate from model inference. An isolated Copilot
local-marketplace install discovered the MCP server and skill as enabled, and the
project extension registered the `context-overflow-review` and
`context-overflow-paste-review` canvases with no agent-callable actions. An
isolated Agency `local:<bundle>` launch completed, but
its in-session plugin listing did not expose the ephemeral component inventory;
that smoke is therefore evidence of bundle loading only, not full Agency
component compatibility. Installed-runtime compatibility is determined by the
fail-closed preflight, not npm package metadata or a version guess.

One explicitly authorized **non-inference** installed-host preflight also
completed SDK connect/builtin-plugin registration, existing gh-cli auth status,
fresh empty session creation, tool initialization, and an exactly empty
model-visible tool set. Its configured plugin server's live MCP `tools/list`
returned the complete tool set available at the time of that preflight, proving native `${PLUGIN_ROOT}` resolution and bundled
server startup. No prompt was sent, no tool invoked, and no approval created;
the owned process/session/configuration were cleaned up. This does not establish
model entitlement, availability or inference quality.
No live paid inference/evaluation or automated human-approval flow is part of
this implementation's tests; deterministic provider fixtures are clearly labeled.
Authenticated end-to-end model execution is not claimed.

The bundle contains JavaScript SDK code, **not** a redistributed Copilot engine.
Unused native FFI transport is explicitly replaced at build time by a throwing
unsupported-transport module; only explicit stdio is supported. All retained
third-party licenses are included in `THIRD_PARTY_NOTICES.txt`, including the
SDK MIT notice omitted from its npm archive. The original project `LICENSE`
is unchanged. Build-time SDK optional runtime/native packages are not runtime
prerequisites of this stdio-only artifact.

TypeScript remains strict for application code. Only the separately compiled
SDK worker uses `skipLibCheck` for upstream SDK 1.0.13 / vscode-jsonrpc 8.2.1
declaration incompatibilities with TypeScript 7 (`SessionDeletedEvent` optional
metadata and disposable `MapIterator` returns). The worker's own code is still
typechecked against the real SDK; core, MCP, CLI and tests retain declaration
checking. No runtime schema validation is disabled.

Agency marketplace distribution is a **later explicit decision** requiring
contributor access and scans. `agency.json` is optional locally and required for
Agency marketplace distribution. A future playground submission would add
`plugins/context-overflow`; generated marketplace manifests are not hand-edited.
No marketplace PR, release, public publication or external-source redirect is
created here.

References:

- [Copilot plugin reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
- [Creating Copilot plugins](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/plugins-creating)
- [Agency plugin authoring](https://eng.ms/docs/coreai/devdiv/one-engineering-system-1es/1es-jacekcz/startrightgitops/agency/tools/plugins/creating-plugins.html)
- [SDK 1.0.13 source](https://github.com/github/copilot-sdk/tree/f13e4a2cc7e4e220974d2333142234e162a3252e)

The Agency web page required access during research; the corresponding installed
Agency documentation and implementation were inspected instead.
