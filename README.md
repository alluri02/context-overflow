# Context Overflow

```mermaid
flowchart LR
    A[User-selected local files] --> B[Intake and classification]
    B --> C[Evidence extraction]
    C --> D[Conservative reduction and validation]
    D --> E[(Local case store)]
    E --> F[CLI or loopback review UI]
    F -->|Restore or reprepare| D
    F -->|Explicit human approval| G[Bound approval receipt]
    G --> H[Copilot or Agency plugin]
    H --> I[Fresh isolated Copilot session<br/>Approved context only, zero tools]
```

Context Overflow prepares smaller, evidence-preserving troubleshooting context
before a coding agent reasons over it. Selected files stay local while you inspect
the prepared result, restore omitted content, and explicitly approve the exact
payload.

The project does not host a service, approve content automatically, or edit target
code. It also cannot remove content that was already pasted into an existing agent
conversation.

## Prerequisites

- Node.js **24.13.1 or newer in the 24.x line**
- npm **11.8 or newer in the 11.x line**
- Windows or Linux
- GitHub Copilot CLI or Agency only when testing the plugin integration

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

Prepare a case and open the local review UI:

```powershell
$store = ".\.context-overflow"
$result = npm run --silent cli -- prep --json --store $store `
  --request "Diagnose the failing build." `
  --source-id build .\fixtures\foundation\build.log

$case = ($result | ConvertFrom-Json).caseHandle
npm run --silent cli -- preview --store $store --case $case
```

Open the printed `http://127.0.0.1:<port>` URL. Review the evidence, omissions,
warnings, and prepared text before approving. Approval records a local decision;
it does not send anything by itself.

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
build source for diagnosing the failing build. Do not open the review until I ask.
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
2. `context_prepare` creates a pending receipt without returning the raw files.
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
| `packages` | Intake, classification, evidence, reduction, retrieval, review, and evaluation libraries |
| `apps\cli` | Local command-line workflow |
| `apps\preview` | Loopback review UI |
| `apps\plugin` | MCP server and approved Copilot handoff |
| `skills\prepare-context` | Instructions used by Copilot and Agency |
| `dist\context-overflow` | Generated distributable plugin |

For security boundaries, configuration details, approval behavior, and handoff
limitations, read [PLUGIN.md](PLUGIN.md). For the offline and optional live
evaluation workflow, read [EVALUATION.md](EVALUATION.md).

## References

- [Creating GitHub Copilot CLI plugins](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/plugins-creating)
- [GitHub Copilot CLI plugin reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
- [Agency plugin authoring](https://eng.ms/docs/coreai/devdiv/one-engineering-system-1es/1es-jacekcz/startrightgitops/agency/tools/plugins/creating-plugins.html)

## License

Apache-2.0. See [LICENSE](LICENSE).
