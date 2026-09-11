# Context Overflow

**The evidence layer for coding agents.**
Know whether the answer is even in the context before you trust it.

```text
Evidence sufficiency: 43% — the inner exception this failure points at
is not present in the context you provided.

  + An observed failure signal      (20 pts)  present
  + The declared failure type       (15 pts)  present
  ~ The code location of the failure(16 pts)  partial
  ! The cause the failure points at (25 pts)  absent
  ! The source files it names       (16 pts)  absent
  ! A reproduction command          ( 8 pts)  absent

  Named in the evidence but absent from the context:
    - /var/log/payments/settlement-inner-8f2c1.txt

Gate: gather-more-evidence
```

Everyone else compresses context. Context Overflow tells you when the answer
**isn't in there** — before an agent answers confidently from evidence it never
had. A stronger model cannot compensate for missing evidence.

## Run the demo

```powershell
npm ci
npm run build
npm run demo
```

It runs offline and deterministically in about ten seconds, with no model call
and no network. See [DEMO.md](DEMO.md) for what each step proves.

https://github.com/alluri02/context-overflow/raw/main/docs/context-overflow-demo.mp4

![The evidence sufficiency score flipping from 43% to 92% after one named file is supplied](docs/demo-sufficiency.png)

```mermaid
flowchart LR
    A[User-selected local files] --> B[Intake and classification]
    B --> C[Evidence extraction]
    C --> D[Evidence sufficiency score]
    D --> E{Evidence gate}
    E -->|gather more evidence| F[Named but absent files]
    F -->|fetch and re-prepare| C
    E -->|proceed| G[Conservative reduction and validation]
    G --> H[(Local case store)]
    H --> I[CLI or loopback review UI]
    I -->|Explicit human approval| J[Bound approval receipt]
    H --> K[Portable, hash-verified case file]
    K --> L[GitHub issue · replay · diff]
    J --> M[Copilot or Agency plugin]
```

## The three things this does

### 1. Evidence sufficiency, before the agent answers

A deterministic weighted score of the evidence classes a task actually requires:
an observed failure, its declared type, its location in code, the cause it points
at, the files it names, and a way to reproduce it. Weights depend only on the
declared intent and always sum to 100. Partially satisfied classes earn half
weight.

The actionable output is `namedButAbsent`: files the protected evidence refers to
that you never supplied. That is the list that tells you what to fetch next.

The gate has exactly **two** outcomes — `proceed` or `gather-more-evidence`.
There is no model tier, no router, and no automatic model switch anywhere in this
tool. Sufficiency is evidence coverage, not a probability, a confidence score, a
correctness guarantee, or approval to send anything.

**The gate is advisory on read and blocking on write.** Asking a question with
weak evidence returns the same `gather-more-evidence` decision and answers anyway;
editing files or opening a pull request on that evidence is *withheld*, and the
command exits `2` so a caller can observe the refusal. Nobody is interrupted for
asking a question — the brakes engage only when an agent is about to take a
durable action, which is what keeps the control usable rather than resented.

```powershell
npm run --silent cli -- gate --action read  --request "Fix this failing build" --source-id build fixtures/foundation/build.log  # exits 0
npm run --silent cli -- gate --action write --request "Fix this failing build" --source-id build fixtures/foundation/build.log  # exits 2
```

`--override <actor> [--reason <text>]` records that a human accepted the risk. An
override **never changes the decision or the enforcement** — only the audit trail
— so the refusal stays on the record and remains reviewable months later.

**"Fix this error" is scored as a diagnosis.** That phrasing is the most common a
developer uses and it classifies as `implement`, whose profile weights the source
files a change touches far above the causal chain — which a pasted stack trace
trivially satisfies. A fix for a failure cannot be grounded without first
diagnosing it, so an *inferred* non-diagnostic intent escalates to the diagnose
profile when failure evidence is present, and reports `escalated-to-diagnose`
rather than escalating silently. An explicit `--intent` is always honoured.

### 2. A case file, not a prompt

`casefile export` produces a portable, hash-verified evidence bundle: the
sufficiency report, every protected occurrence with exact provenance and SHA-256,
every omission handle, the prepared payload digest, a stable evidence digest and a
replay-prompt digest.

```powershell
npm run --silent cli -- casefile export --store $store --case $case --out bug.case.json
npm run --silent cli -- casefile verify bug.case.json
npm run --silent cli -- casefile issue  bug.case.json --out bug.md
npm run --silent cli -- casefile replay bug.case.json
npm run --silent cli -- casefile diff   before.case.json after.case.json
```

It attaches to a GitHub issue or an ADO bug, replays on any agent and any model
later, verifies independently, and diffs against a future run. Every failing CI
run can produce one, so a bug arrives with a verified repro instead of a log dump.

We didn't shrink the prompt. We created the repro case that never existed.

### 3. An evidence contract that fails closed

`attack` copies a case into a private workspace, tampers it six ways, and proves
the pipeline refuses each one. It never touches the case you point it at, and it
exits nonzero if any tampered case is accepted.

```powershell
npm run --silent cli -- attack --store $store --case $case
```

| Attack | Contract |
| --- | --- |
| `elide-protected-span` | Protected evidence must survive byte-exact in the payload that claims to cover it |
| `rewrite-protected-span` | An occurrence must still hash to its recorded protected bytes |
| `tamper-source-blob` | A stored blob must hash to the handle that names it |
| `tamper-omission-blob` | An omission must return exactly the bytes that were removed |
| `tamper-case-root` | The stored root must be the canonical case the caller named |
| `forge-package-record` | The persisted package encoding must be canonical and unduplicated |

## What it does not do

It does not host a service, approve content automatically, select or switch
models, edit target code, or remove content that was already pasted into an
existing agent conversation. Sources whose family is not confidently recognized
are never reduced at all.

## Prerequisites

- Node.js **24.13.1 or newer in the 24.x line**
- npm **11.8 or newer in the 11.x line**
- Windows or Linux
- GitHub Copilot CLI or Agency only when testing the plugin integration
- `ffmpeg` only when rendering the demo video

## Build

From the repository root:

```powershell
npm ci
npm run build
```

The distributable plugin is created at:

```text
dist\context-overflow
```

Use the complete directory as the plugin. Do not install the repository root
because it does not contain the bundled runtime.

Run the repository checks with:

```powershell
npm run typecheck
npm test
```

## Use the local CLI

List all commands:

```powershell
npm run --silent cli -- --help
```

Run a simple intake:

```powershell
npm run --silent cli -- ingest `
  --request "Diagnose the failing build." `
  --source-id build .\fixtures\foundation\build.log
```

Prepare a case, read its sufficiency, and open the local review UI:

```powershell
$store = ".\.context-overflow"
$result = npm run --silent cli -- prep --json --store $store `
  --request "Diagnose the failing build." `
  --source-id build .\fixtures\foundation\build.log

$case = ($result | ConvertFrom-Json).caseHandle
npm run --silent cli -- review start --store $store --case $case
npm run --silent cli -- preview --store $store --case $case
```

`review start` prints the sufficiency score, every requirement and every named
but absent file. Open the printed `http://127.0.0.1:<port>` URL to see the same
score as the headline of the review UI, above the evidence, omissions and
warnings. Approval records a local decision; it does not send anything by itself,
at any sufficiency percentage.

## Configure the plugin

The MCP plugin only reads files selected in an owner-controlled JSON file. Create
the workspace, store parent, and configuration file before starting Copilot or
Agency.

Example `C:\work\context-config.json`:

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

`workspace` and `store` must be absolute local paths. Each source path is relative
to the configured workspace. Keep the store outside the plugin directory.

Set the configuration and bundle paths in the shell that launches the host:

```powershell
$env:CONTEXT_OVERFLOW_CONFIG = "C:\work\context-config.json"
$plugin = (Resolve-Path .\dist\context-overflow).Path
```

The optional approved Copilot handoff also requires a concrete Copilot executable
and model in this configuration. See [PLUGIN.md](PLUGIN.md) for that stricter
setup.

## Test from the GitHub Copilot app

Install the built artifact and confirm that its MCP server and skill are visible:

```powershell
copilot --no-auto-update plugin install $plugin
copilot --no-auto-update plugins list --kind mcp --kind skill --scope plugin
```

Close any existing GitHub Copilot app process so the new process inherits
`CONTEXT_OVERFLOW_CONFIG`, then restart the app. If you use Agency Mode, launch it
with:

```powershell
agency gh-app
```

Start a new session and use a prompt such as:

```text
Use the prepare-context skill. List the configured source IDs, then prepare the
build source for diagnosing the failing build. Report the evidence sufficiency
score and anything the failure names that I did not supply. Do not open the
review until I ask.
```

Then ask the agent to open the local review. Open the returned loopback URL
yourself, inspect the prepared context, and approve or reject it. Finally, ask the
agent to read the current receipt. Test `context_handoff` only when the optional
Copilot configuration is present and you explicitly want to send the approved
payload.

After rebuilding, reinstall the local plugin so Copilot does not use a cached
copy.

## Test with Agency CLI

For development, load the bundle directly without installing it:

```powershell
agency copilot --no-config-plugins --plugin "local:$plugin"
```

Inside the session, run `/plugin list` and `/skills list`, then use the same
`prepare-context` prompt shown above.

To install it across Agency sessions instead:

```powershell
agency --no-aec plugin install "local:$plugin" `
  --engine copilot `
  --cache-policy skip `
  --fetch-mode foreground `
  --update-check-ttl 0

agency --no-aec plugin list --engine copilot
```

A successful local smoke test should confirm that:

1. `context_sources` returns only the configured source IDs.
2. `context_prepare` creates a pending receipt with an evidence sufficiency score
   and gate decision, without returning the raw files.
3. `context_open_review` returns a loopback URL.
4. Approval requires a real action in the review UI or interactive CLI.
5. `context_receipt` reports the exact current decision and binding.

## Publish to the Agency marketplace

This repository is not currently published. Agency marketplace publication is a
repository contribution workflow; there is no `agency publish` command.

1. Choose a release version, update the source metadata consistently, and run
   `npm ci`, `npm run build`, `npm run typecheck`, and `npm test`.
2. Confirm that `dist\context-overflow` contains `plugin.json`, `agency.json`,
   `.mcp.json`, `skills`, `runtime`, `client`, `LICENSE`, and
   `THIRD_PARTY_NOTICES.txt`.
3. Obtain contributor access to the Agency playground marketplace repository.
4. Copy the complete built plugin into `plugins\context-overflow` in that
   repository.
5. Keep `agency.json` at the plugin root. This project declares the `copilot`
   engine, `developer-tools` category, and Windows/Linux platforms.
6. Run the marketplace repository's required generator, manifest validation,
   security, and license scans. Do not hand-edit generated marketplace or catalog
   manifests.
7. Open a pull request, complete the marketplace review, and merge only after all
   required checks pass.

After publication, consumers can add the playground marketplace and install the
plugin:

```powershell
agency marketplace add --marketplace playground --engine copilot
agency plugin install "market:context-overflow@playground" --engine copilot
agency plugin list --engine copilot
```

The exact marketplace repository, PR template, and validation commands are owned
by the Agency team and can change. Follow that repository's current contribution
instructions.

## Project layout

| Path | Purpose |
| --- | --- |
| `packages\core` | Contracts, provenance, evidence sufficiency and the evidence gate |
| `packages` | Intake, classification, evidence, reduction, retrieval, review, and evaluation libraries |
| `packages\casefile` | Portable, hash-verified case files: export, verify, diff, issue, replay |
| `apps\cli` | Local command-line workflow, `demo` and the `attack` harness |
| `apps\preview` | Loopback review UI |
| `apps\plugin` | MCP server and approved Copilot handoff |
| `skills\prepare-context` | Instructions used by Copilot and Agency |
| `scripts\demo-video.mjs` | Renders the recorded demo to MP4 with ffmpeg (`npm run demo:video`) |
| `docs\context-overflow-demo.mp4` | Recording of the offline demo |
| `dist\context-overflow` | Generated distributable plugin |

For the demo script, read [DEMO.md](DEMO.md). For security boundaries,
configuration details, approval behavior, and handoff limitations, read
[PLUGIN.md](PLUGIN.md). For the offline and optional live evaluation workflow and
prepared-case findings, read [EVALUATION.md](EVALUATION.md).

## References

- [Creating GitHub Copilot CLI plugins](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/plugins-creating)
- [GitHub Copilot CLI plugin reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
- [Agency plugin authoring](https://eng.ms/docs/coreai/devdiv/one-engineering-system-1es/1es-jacekcz/startrightgitops/agency/tools/plugins/creating-plugins.html)

## License

Apache-2.0. See [LICENSE](LICENSE).
