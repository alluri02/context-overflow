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

## Why compressing is not enough

An oversized paste is one of three problems, and a developer cannot tell them
apart by looking at it. They demand **opposite** remedies, which is why a tool
that only compresses is unsafe: it applies the noise remedy to every input.

```mermaid
flowchart TD
    A["Developer pastes — unchanged habit"] --> B{"Sufficiency check<br/>deterministic, outside the model"}
    B -->|"Required evidence present, buried"| C["CASE 1 · Noise"]
    B -->|"Required evidence absent"| D["CASE 2 · Gap"]
    B -->|"Evidence contradicts itself"| E["CASE 3 · Conflict"]
    C --> F["Reduce + protect<br/><b>Gate: ANSWER</b>"]
    D --> G["Name the missing artifact<br/><b>Gate: ASK → BLOCK</b>"]
    E --> H["Surface the contradiction<br/><b>Gate: ASK</b>"]
    F --> I["Case File"]
    G --> I
    H --> I
```

| Case | What is true | Wrong remedy | What this does |
| --- | --- | --- | --- |
| **Noise** | The cause is in the paste, buried under repetition and successful output | — | Reduce the surroundings, protect the evidence, answer |
| **Gap** | The cause is **not in the paste at all** | Compressing. It deletes the sparseness that signalled the absence and leaves the model *more* confident while still wrong | Name the artifact that would supply it, and withhold a durable action |
| **Conflict** | The paste contradicts itself — a stale trace beside current code, two interleaved runs | Silently picking one | Surface both occurrences; never resolve them for you |

Compressors cannot tell case 1 from case 2, because telling them apart requires
knowing what the task *needs*, not what the text *contains*.

## Paste a log. Get the prompt that should have been sent.

One command. It scores the evidence, strips the noise, and prints the prepared
prompt — or refuses and tells you what is missing.

```powershell
npm ci && npm run build

# Case 1: everything needed is in there, buried under 840 passing tests
npm run --silent cli -- ask "Fix this failing test" --log .\fixtures\ask\full-test-run.tap
```

```text
1. What you pasted
1 source(s), 851 lines, ~12,712 estimated tokens.

2. Is the answer even in there?
Evidence sufficiency: 64% (partial); profile diagnose (escalated-to-diagnose).
  + An observed failure signal    + The declared failure type
  + The code location             ~ The cause the failure points at

3. Proceed with caution
The cause is present but the case is incomplete.

4. What gets sent instead of the dump
Original: ~12,712 tokens    Prepared: ~385 tokens    Removed: 97%
```

**97% removed, and the one `not ok` line survives byte-exact.** The 840 passing
tests are collapsed into a retrieval handle, not deleted — you can fetch them back.

```powershell
# Case 2: the cause is genuinely not in the paste
npm run --silent cli -- ask "Fix this failing test" --log .\fixtures\ask\missing-the-cause.tap
```

```text
Evidence sufficiency: 28% — the context you provided is explicitly elided or
truncated where the cause would appear.
  ! The cause the failure points at (25 pts): absent
  ! The source files the failure names (16 pts): absent

3. Not enough evidence to answer
The cause is not present in what you pasted. Nothing was sent.
Supply the evidence named above and run this again, or pass --autopilot.
```

Exit code `2`. **Nothing was sent**, because no model can recover a cause that was
never pasted.

### Autopilot: when you cannot stop to fetch it

An agent running unattended cannot go and find the missing evidence. So `--autopilot`
sends it anyway — and prepends the warning **to the prompt itself**, so it reaches
the model rather than scrolling past a human:

```powershell
npm run --silent cli -- ask "Fix this failing test" --log .\fixtures\ask\missing-the-cause.tap --autopilot
```

```text
[CONTEXT OVERFLOW - INCOMPLETE EVIDENCE]
Evidence sufficiency: 28% (insufficient).
The following required evidence is missing or incomplete:
- The cause the failure points at: the context you provided is explicitly elided
  or truncated where the cause would appear.
- The source files the failure names: no source file is named by the captured failure.
Do not assert a root cause that depends on evidence listed above as absent.
Say what is missing instead of inferring it.

Fix this failing test
...prepared context...
```

Autopilot changes the **outcome**, never the **finding**: the JSON still reports
`enforcement: "blocking"`. The refusal stays on the record.

### Use it on your own log

```powershell
Get-Content .\my-failure.log | npm run --silent cli -- ask "why did this fail?"
```

Add `--json` for the machine-readable decision, including the exact `prompt` that
would be sent. A refused ask reports `"prompt": null` — it never leaks a
ready-to-send prompt.

## Run the full demo

```powershell
npm run demo
```

It runs offline and deterministically in about ten seconds, with no model call
and no network. See [DEMO.md](DEMO.md) for what each step proves.

https://github.com/alluri02/context-overflow/raw/main/docs/context-overflow-demo.mp4

![The evidence sufficiency score flipping from 43% to 92% after one named file is supplied](docs/demo-sufficiency.png)

```mermaid
flowchart TD
    A["Pasted log, test output, or local files"] --> B["Intake and family classification"]
    B --> C["Deterministic evidence extraction"]
    C --> D["Resolve scoring profile<br/>explicit intent wins · 'fix this' plus failure evidence<br/>escalates to diagnose · no intent defaults to diagnose"]
    D --> E["Evidence sufficiency score<br/>6 weighted evidence classes, summing to 100"]
    E --> F{"Evidence gate"}
    F -->|"sufficient"| G["proceed"]
    F -->|"action=read"| H["advisory<br/>answers anyway · exit 0"]
    F -->|"partial · action=write"| I2["caution<br/>allowed, gaps recorded · exit 0"]
    F -->|"insufficient · action=write"| I["blocking<br/>action withheld · exit 2"]
    I -.->|"--override actor"| J["Override recorded<br/>decision unchanged"]
    H --> K["namedButAbsent<br/>files the failure names<br/>that were never supplied"]
    I --> K
    I2 --> K
    K -.->|"fetch one file and re-run"| C
    G --> L["Conservative reduction and fail-closed validation"]
    L --> M[("Local case store")]
    M --> N["CLI or loopback review UI"]
    N -->|"explicit human approval"| O["Bound approval receipt"]
    M --> P["Portable hash-verified case file"]
    P --> Q["GitHub issue · replay · diff · verify"]
    O --> R["Copilot or Agency plugin"]
```

Nothing in that flow calls a model. The score, the gate and the contract are all
deterministic — not because a model cannot notice that something is missing, but
because it cannot be relied on to. In the ICLR 2025 study that established context
sufficiency as a measurable property, fine-tuning models specifically to abstain on
insufficient context [did not produce more abstentions than standard
RAG](https://openreview.net/forum?id=Jjr2Odj8DJ); those models kept answering, and were
still wrong at least 31% of the time. Models also [cannot reliably correct their own
reasoning without external feedback](https://arxiv.org/abs/2310.01798).

Enforcement needs a stronger property than *usually right*. A gate whose failure mode is
correlated with the generator's failure mode cannot bound it, and a sampled judgement
cannot be replayed, audited, or shown to be untampered months later. Determinism is what
makes the verdict reviewable — by you now, and by anyone re-running the case file later.

## Explore the local audit dashboard

After building, run:

```powershell
npm run dashboard
```

Open the printed local capability URL. The dashboard derives classification,
intent confidence, CQ-01 through CQ-07 signal hits, missing-evidence counts,
accepted-context token reduction, model-selection advice and decisions, user
acceptance, and decision timelines from
**15 explicitly simulated session recordings**, not hardcoded UI totals. The
quality and reduction fields come from the pipeline's canonical
`ContextAssessment`; the dashboard does not score the context again. It is
read-only and makes no model or remote analytics calls.

Enable automatic-paste production capture once:

```powershell
npm run --silent cli -- telemetry setup
```

Restart the host, exercise an automatic paste review, then open the real local
recordings:

```powershell
npm run dashboard
```

Real-root launches default to interactive recordings and never fall back to
sample data. The selected root must contain
`sessions\<auditSessionId>.session\session.json` and per-producer JSONL streams
under its `events` directory. Use `dashboard --demo` explicitly for mock data or
`dashboard --audit-root <absolute-directory>` to inspect another root.

## Score a log in 30 seconds

The fastest way to see what this does. No store, no review, no plugin:

```powershell
npm ci
npm run build

npm run --silent cli -- gate --action read `
  --request "Fix this failing build" `
  --source-id build .\fixtures\foundation\build.log
```

```text
Evidence sufficiency: 49% — only an outermost failure is present; no causal link
is declared, so a deeper cause cannot be ruled in or out.
[##########..........] 49% (insufficient); profile diagnose (escalated-to-diagnose).
  + An observed failure signal (20 pts): present - 1 observed error or failing-test line(s) are present.
  ! The declared failure type (15 pts): absent - no error or exception type is declared anywhere in the context you provided.
  ~ The code location of the failure (16 pts): partial - file and line coordinates are present, but no stack frame ties them to the failure.
  ~ The cause the failure points at (25 pts): partial - only an outermost failure is present; ...
  ! The source files the failure names (16 pts): absent - the failure names 1 file(s) and none of them are in the context you provided, starting with src/example.ts.
  + A command that reproduces the failure (8 pts): present - 1 recorded command(s) show how the failure was produced.
  Named in the evidence but absent from the context:
    - src/example.ts (1 reference(s))

Requested action: read
Decision: gather-more-evidence (advisory)
```

Note `escalated-to-diagnose`: the request said *fix*, which classifies as
`implement`, but a fix cannot be grounded without first diagnosing the failure.

Now ask for the same thing as a **durable action** and watch it be withheld:

```powershell
npm run --silent cli -- gate --action write `
  --request "Fix this failing build" `
  --source-id build .\fixtures\foundation\build.log
echo $LASTEXITCODE   # 2
```

```text
Requested action: write
Decision: gather-more-evidence (blocking)
  - ...
  - This is a durable action, so it is withheld until the named evidence is
    supplied. Asking a question with the same context is never refused.
```

Record a human accepting the risk, and watch the refusal stay on the record:

```powershell
npm run --silent cli -- gate --action write --override "$env:USERNAME" --reason "Known flake" `
  --request "Fix this failing build" `
  --source-id build .\fixtures\foundation\build.log
echo $LASTEXITCODE   # 0 — permitted, but still recorded as blocking
```

### When the cause is present but the case is incomplete

A `partial` verdict is not blocked. The cause *is* there; only the surrounding
case is thin, so the action proceeds and the gaps travel with it:

```text
Evidence sufficiency: 76% — the failure names 3 file(s) and none of them are in
the context you provided, starting with /src/Payments.Settlement/RateTable.cs.
[###############.....] 76% (partial); profile diagnose (declared-intent).

Requested action: write
Decision: gather-more-evidence (caution)
PROCEED WITH CAUTION — the cause is present but the case is incomplete. This
action is allowed; the gaps below travel with it.
```

Exit `0`, no override needed. Only an **insufficient** verdict — the cause absent
entirely — withholds the action.

### Score your own log

Point it at any file you have, or pipe from stdin:

```powershell
npm run --silent cli -- gate --action write --request "Why did this fail?" --source-id mine .\my-failure.log

Get-Content .\my-failure.log | npm run --silent cli -- gate --action write --request "Why did this fail?" --source-id mine -
```

Add `--json` for the machine-readable gate, including `requestedAction`,
`enforcement`, `override` and the full sufficiency report.

### Command reference

| Command | What it is for |
| --- | --- |
| `ask` | **Start here.** Paste a log, get the prompt that should be sent instead |
| `gate` | Score supplied context and decide what the agent may do with it |
| `demo` | The full offline story, end to end, in about ten seconds |
| `attack` | Prove the evidence contract refuses six kinds of tampering |
| `ingest` / `extract` | Intake and protected-evidence extraction, as JSON |
| `prep` / `retrieve` | Durable reversible preparation and exact-byte retrieval |
| `review` / `preview` | Inspect, restore and explicitly approve a prepared case |
| `casefile` | `export`, `verify`, `diff`, `issue`, `replay` a portable case |
| `eval` | Offline paired evaluation over synthetic fixtures |
| `handoff` | Send an approved case to a fresh, tool-denied Copilot session |

## The four things this does

### 1. Evidence sufficiency, before the agent answers

A deterministic weighted score of the evidence classes a task actually requires.
**The class set itself depends on the task, not only the weights** — because a
task that has no failure cannot be scored on failure evidence. Weights always sum
to 100 within a profile, and partially satisfied classes earn half weight.

| Profile | Evidence classes scored |
| --- | --- |
| `diagnose`, `explain`, `summarize` | An observed failure, its declared type, its location in code, the cause it points at, the files it names, and a way to reproduce it |
| `implement`, `review` | Where the work applies, how we will know it is done, and what must not break |

**Where the diagnosis classes come from.** They descend from established
software-engineering research rather than being invented here. *What Makes a Good
Bug Report?* ([Bettenburg et al., FSE 2008](https://doi.org/10.1145/1453101.1453146);
extended in [IEEE TSE 36(5), 2010](https://doi.org/10.1109/TSE.2010.63)) surveyed
developers on which report elements — steps to reproduce, stack traces, test
cases, observed versus expected behaviour — determine whether a defect is
fixable, and quantified the mismatch between what reporters supply and what
developers actually need. That is evidence-class-based sufficiency scoring for
diagnosis, published in 2008, for humans. The contribution here is automating it
and enforcing it at an agent's write boundary — not the idea that classes matter.

**Why the other profiles use three axes instead.** *Information is All You Need:
Requirements Engineering Quality Reframed* ([Femmer & Frattini, RE 2026](https://doi.org/10.1109/re68928.2026.00054))
reframes specification quality as information sufficiency **relative to the
consuming task**. On that reading the six bug-report classes are the *debugging
instantiation* of a more general frame — steps to reproduce are a debugging
oracle; a stack trace is a debugging target. For work that changes or judges code
the same frame instantiates as target, oracle and constraints: *do I know where,
do I know done, do I know what not to break.*

**Be clear about what is and is not grounded.** The diagnosis classes are
literature-backed, and code review has a direct analogue in
[Pascarella et al., CSCW 2018](https://doi.org/10.1145/3274404). For feature work
there is **no equivalent empirically-derived taxonomy in the literature at all** —
no "what makes a good feature request" study, and none for test authoring either.
Extending the Bettenburg frame to those task types is a contribution claim, not a
citation, and it is stated here as one.

**Calibration is future work, and the weights are inspectable.** The per-intent
weights are a reasoned starting point, not a validated instrument; no calibration
study against resolution outcomes has been run yet. What the design does
guarantee is that the weights are visible, adjustable and versioned as
`evidence-sufficiency-v1` — so disagreeing with a score is a configuration change
with a recorded diff, not an argument with an opaque judgement. A model-based
rater cannot offer that. False alarms are the failure mode that matters most here
— a gate that blocks a well-specified request is worse than no gate — so absent
constraints cost a well-specified task 15 points rather than blocking it.

**Volume must not be able to buy a score.** If pasting more could raise the
number, the cheapest way to pass would be to dump everything — which is the
behaviour this project exists to discourage. So the two axes that require a
decision are read only from what the developer wrote, with fenced blocks,
delimited artifacts and code lines removed. A test file asserting how
authentication behaves is a done-condition for *that code*, not for the rate
limiting being requested, and it no longer counts as one. Concretely: `Add rate
limiting please` plus a code dump scores **40% and is refused**, while the same
request stating where it goes, what returns `429`, and what must not break scores
**100%**. Reference tracing has the same property in the opposite direction — the
more the evidence names, the more can be found absent, so a larger paste cannot
quietly improve its own standing.

The actionable output is `namedButAbsent`: files the protected evidence refers to
that you never supplied. That is the list that tells you what to fetch next.

The gate has exactly **two** outcomes — `proceed` or `gather-more-evidence`.
There is no model tier, no router, and no automatic model switch anywhere in this
tool. Sufficiency is evidence coverage, not a probability, a confidence score, a
correctness guarantee, or approval to send anything.

**The gate is advisory on read and enforced only on write.** Asking a question
with weak evidence returns the same `gather-more-evidence` decision and answers
anyway. A durable action — editing files or opening a pull request — is enforced,
and *how* depends on what is actually missing. Nobody is interrupted for asking a
question; the brakes engage only when an agent is about to act.

| `--action` | Evidence sufficient | Evidence **partial** (cause present, case incomplete) | Evidence **insufficient** (cause absent) |
| --- | --- | --- | --- |
| `read` — ask a question | `proceed`, exit `0` | **advisory**, answers anyway, exit `0` | **advisory**, answers anyway, exit `0` |
| `write` — edit files, open a PR | `proceed`, exit `0` | **caution** — allowed, gaps recorded, exit `0` | **blocking** — withheld, exit `2` |

Enforcement is graduated on purpose. Blocking and warning answer different
failures: `blocking` means the cause is **not present at all**, so a change
grounded in it would be a guess; `caution` means the cause *is* present but the
case is incomplete, so the action proceeds and its incompleteness travels with
it. Blocking a 92-percent case would train people to reach for the override,
which is exactly how a control decays into noise.

`--override <actor> [--reason <text>]` records that a human accepted the risk. An
override **never changes the decision or the enforcement** — only the audit trail
— so the refusal stays on the record and remains reviewable months later. The
contract rejects an override on a gate that did not actually withhold anything.

**"Fix this error" is scored as a diagnosis.** That phrasing is the most common a
developer uses and it classifies as `implement`, whose profile weights the source
files a change touches at **47** against **10** for the causal chain — and a
pasted stack trace names files, so it trivially satisfies the heavy requirement. A
failure with no recoverable cause would have scored as sufficient and permitted a
code change. An *inferred* non-diagnostic intent therefore escalates to the
diagnose profile when failure evidence is present, and reports
`escalated-to-diagnose` rather than escalating silently. An explicit `--intent` is
always honoured, and absent intent still defaults to diagnose.

See [Score a log in 30 seconds](#score-a-log-in-30-seconds) to run all of this.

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

### 4. An answer receipt, after the agent answers

Sufficiency scores what goes in. Nothing scored what came back. The isolated
session receives the frozen approved payload and nothing else — no repository, no
tools, no earlier conversation — so every claim the answer quotes can be resolved
byte-exactly against those same approved bytes, with no oracle, no fixture and no
expected answer.

```json
"grounding": {
  "status": "ungrounded",
  "claims": { "total": 4, "supported": 3, "unsupported": 1 },
  "unsupported": [
    { "sourceId": "settlement-log", "reason": "absent-from-approved-context",
      "quotePreview": "TimeoutException: the batch expired after 30s.", "occurrence": 1 }
  ]
}
```

That quote was produced, not read. The session could not have read it, because it
was never shown it.

| Status | Meaning |
| --- | --- |
| `grounded` | Every cited claim resolves to exact text in the approved context |
| `ungrounded` | At least one claim quotes text the session was never shown |
| `uncited` | The answer cites no evidence, so nothing in it is traceable |
| `unstructured` | The answer makes no checkable claim |

`uncited` and `unstructured` are abstentions, not passes: an answer that was never
checked is never reported as grounded. Unsupported quotes are echoed truncated, so
a receipt never restates fabricated text as if it were evidence.

This is the same non-overlapping occurrence lookup the evaluation harness uses on
bundled fixtures, promoted into the product path — which is the whole point.
Grading a fixture proves the harness works; grading an unseen answer live, with no
expected answer to compare against, is what turns traceability into a control
instead of a benchmark. Ask for citations through the `request` you already pass
to preparation; the approved payload is never rewritten to obtain them, because it
is hashed and human-approved.

It is byte-level traceability, **not** a correctness judgement. A grounded answer
can still be wrong. It just cannot be invented.

## What it does not do

It does not host a service, approve content automatically, select or switch
models, edit target code, or remove content that was already pasted into an
existing agent conversation. Sources whose family is not confidently recognized
are never reduced at all.

## Related work

**The intervention point is validated.**
[CodeScout](https://arxiv.org/abs/2603.05744) (arXiv, March 2026) enhances
underspecified problem statements *before* a software agent runs, reporting a 20%
relative improvement in resolution — up to 27 additional issues on SWE-bench
Verified — without modifying the agent's scaffold. Independent evidence that
acting before execution, from outside the agent, is the right place to stand.

**This complements it rather than competing.** CodeScout closes gaps by
pre-exploring the codebase. The canonical missing artifact here is
`/var/log/payments/settlement-inner-8f2c1.txt` — a runtime log the failure
references and nobody attached. It is not in the repository, so code exploration
cannot reach it, and a codebase-only enhancer would still emit a confident,
enhanced, unanswerable statement. The two stack: CodeScout is a remedy when a gap
is fillable from the repo; this is the instrument that tells you whether it is
fillable at all, and names the artifact when it is not.

**Sufficiency is measurable; enforcement is the gap.**
[Sufficient Context](https://openreview.net/forum?id=Jjr2Odj8DJ) (ICLR 2025)
established that whether context suffices to answer is a well-defined, measurable
property, and reported abstention gains of 2–10%. What is missing is the
deterministic, replayable, auditable form of that verdict — the form that can gate
a durable write and still be re-checked by a human months later.

**The part with no prior work we could find.** Retrieval augmentation asks whether
the right documents were fetched.
[Attribution](https://aclanthology.org/2023.cl-4.2/) asks whether a claim
is supported by what was retrieved. Clarification asks the user a question. None
of them parse the evidence already supplied to extract identifiers of artifacts
that the evidence *names but does not contain*. The output type — a named
filesystem path, not a score, a category, or a question — is the piece we searched
for and did not find.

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

## Configure the file-based plugin workflow

Automatic chat-paste interception uses a session-local store and does not require
pre-registering source files. The MCP workflow still reads only files selected in
an owner-controlled JSON file. Create the workspace, store parent, and
configuration file before using `/context-overflow:prepare-context`.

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

This repository includes a local development marketplace at
`.github\plugin\marketplace.json`. Build the Agent Plugins 1.0 artifact, register
that marketplace, and install the plugin from the repository root:

For Bash, Git Bash, or another Bash-compatible shell, the complete setup can be
run with:

```bash
chmod +x install.sh
./install.sh
```

The installer runs `npm install`, builds `dist/context-overflow`, installs the
plugin into GitHub Copilot CLI and/or Agency when the corresponding command is
available, and creates the Agency extension bridge when Agency is available. It
fails if neither supported host is installed. Restart the host after the script
completes.

```powershell
npm run build
copilot --no-auto-update plugin marketplace add .
copilot --no-auto-update plugin install context-overflow@context-overflow-local
copilot --no-auto-update plugin list
```

Current GitHub Copilot Desktop builds may run sessions through Agency's Copilot
engine. Its plugin inventory is separate from `copilot plugin list,` so install
the built artifact there too. Then add a user extension bridge because Agency
does not project the plugin's Copilot-specific extension into Desktop's catalog:

```powershell
agency --no-aec plugin install "local:$plugin" --engine copilot --cache-policy skip --fetch-mode foreground --update-check-ttl 0
agency --no-aec plugin list --engine copilot
$extension = Join-Path $HOME '.copilot\extensions\context-overflow'
$entrypoint = Join-Path $plugin 'com.github.copilot\extensions\context-overflow\extension.mjs'
New-Item -ItemType Directory -Force $extension | Out-Null
$entrypointUri = ([Uri]$entrypoint).AbsoluteUri
"import `"$entrypointUri`";" | Set-Content (Join-Path $extension 'extension.mjs') -Encoding utf8
[Environment]::SetEnvironmentVariable('CONTEXT_OVERFLOW_CONFIG', $env:CONTEXT_OVERFLOW_CONFIG, 'User')
$env:CONTEXT_OVERFLOW_CONFIG = [Environment]::GetEnvironmentVariable('CONTEXT_OVERFLOW_CONFIG', 'User')
```

The second assignment is required before launching Desktop from an already-open
terminal or VS Code process; those processes do not automatically refresh user
environment changes.

The extension source is deliberately outside `.github\extensions`, so merely
opening a clean checkout never auto-loads a source extension whose ignored
`dist` runtime is absent. The installed built artifact contributes the extension,
skill, and MCP runtime together.

Close any existing GitHub Copilot app process, then restart the app. In a new
project session, paste recognized developer evidence such as test output, build
output, a stack trace, plain or structured logs (including compact `l`/`@l`
level fields), source, a diff, or an issue report that is at least 40 lines or
roughly 1,000 estimated tokens (ceil of UTF-8 bytes divided by four).
The `onUserPromptSubmitted` hook intercepts it before model processing, even when
the app converted the large paste into its session-owned
`pasted-text-<uuid>.txt` attachment. It prepares a validated reduced case in the
session workspace and automatically opens the
`context-overflow-paste-review` canvas.

The canvas shows:

- evidence sufficiency, verdict, readiness, and missing evidence;
- the original -> prepared estimated token count and reduction;
- one question with **Update evidence** and **Go ahead with this evidence**.

A zero reduction is valid for evidence-dense input. The reversible reducer only
omits profitable repeated physical lines, explicit success lines, and
boilerplate; it retains protected evidence byte-exact rather than summarizing a
few oversized structured-log records.

Go ahead records the user's decision and sends only the prepared payload back to
the current app conversation. Partial or insufficient cases carry an explicit
warning telling the agent not to infer missing facts, while normal coding actions
remain available. Update evidence accepts additional text in the canvas,
rescores it locally, and never puts those bytes into the outer conversation
before reduction. Closing a pending panel cancels the automatic review.

The automatic path intentionally replaces the submitted prompt before it is
persisted or sent to the model. The visible receipt turn is therefore small even
when the original paste is large. Token counts remain deterministic estimates,
not measured provider usage.

For preconfigured local files, invoke the installed skill by its exact slash
command:

```text
/context-overflow:prepare-context

Use the configured build and tests sources to diagnose the failing build.
Report evidence sufficiency and any named-but-absent files. Do not open the
review until I ask.
```

The preparation result includes an `anchorCaseHandle`. To use the app-native
review surface, ask:

```text
Open the Context Overflow review canvas for anchor
blob:sha256:<anchorCaseHandle>.
```

The `context-overflow-review` canvas takes only that anchor and exposes no
agent-callable actions. Select any additional evidence yourself in the canvas;
the browser uploads only the chosen bytes to the loopback server, creates a fresh
review binding, and invalidates any prior approval. Inspect the prepared context,
approve or reject it yourself, then ask the agent to read the current receipt.
`context_open_review` remains a browser-URL fallback when the canvas is
unavailable, but opening that fallback starts or reopens a review. It returns a
`label` holding the same `Sufficiency <percent>% · <verdict>` text as the canvas
chrome, so the loopback URL can be shown as one clickable link that carries the
score. The label is link text, not a decision.

After the skill, MCP server, or canvas is used, the Copilot extension guards
recognized durable writes. Insufficient or unverifiable evidence blocks them,
partial evidence adds a caution, and sufficient evidence preserves the host's
normal permission flow. This is an additional evidence gate, not a replacement
for Copilot permissions. Test `context_handoff` only when the optional Copilot
configuration is present and you explicitly want to send the approved payload.

After rebuilding, run the same marketplace install command again and restart the
app so Copilot does not keep a stale installed copy.

If the extension reports that the plugin is not built, it names the paths it
checked and retries on the next prompt, so finishing `npm run build` recovers the
running session without restarting the app. While the plugin cannot be loaded no
review is armed, so durable writes keep the host's normal permission flow; the
evidence gate only blocks when a review is actually open.

If you use Agency Mode, launch it with:

```powershell
agency gh-app
```

### Automatic-paste limits worth knowing before you demo

The app extension intercepts recognized developer artifacts with at least 40
physical lines. Ordinary prose and prompts below that threshold continue
normally. App-generated pasted-text attachments must be ordinary UTF-8 files
directly inside one of Copilot's own attachment directories —
`.copilot/attachments` or `.copilot/workspaces/<session>/attachments` — and all
attachments in a single prompt must share one such directory. Copilot may place
the `Attached file: … (…)` reference anywhere on a line, even touching the text
typed before or after it; that text becomes the task. A reference whose shape
is not recognized is withheld rather than passed through. When a paste contains
a whole copy of a source or config file that is also attached with "+", CQ-01
replaces the copy in the reduced prompt with that file's name, line range and
location; files are read only from Copilot's attachment directories or the
session workspace, and diagnostic captures stay inline. The workspace
directory is named with Copilot's session identifier, which is not the project
session identifier an extension receives, so the two are deliberately not
compared. Each pasted source
remains bounded to 1 MiB and the accumulated case to 4 MiB. The conservative
reducer folds exact repetition, explicit successful output, blanks, and
separators outside protected evidence; it does not claim that every semantically
irrelevant unique line can be removed.

The MCP server still has no `ask` tool. `ask` remains the standalone terminal
path, while the app extension provides the automatic pre-model paste workflow
and the MCP tools provide the configured-file prepare/review/handoff workflow.

### A ready-made demo configuration

The two `ask` fixtures work unchanged through the plugin. Copy them into a
workspace and point the configuration at them:

```powershell
$demo = "C:\work\context-overflow-demo"
New-Item -ItemType Directory -Force -Path "$demo\logs", "$demo\state" | Out-Null
Copy-Item .\fixtures\ask\full-test-run.tap, .\fixtures\ask\missing-the-cause.tap "$demo\logs"
```

`C:\work\context-overflow-demo\context-config.json`:

```json
{
  "schemaVersion": 1,
  "workspace": "C:\\work\\context-overflow-demo\\logs",
  "store": "C:\\work\\context-overflow-demo\\state\\case-a",
  "sources": [
    { "id": "complete", "path": "full-test-run.tap" },
    { "id": "incomplete", "path": "missing-the-cause.tap" }
  ],
  "allowContentTools": false
}
```

Ask the agent to prepare the `incomplete` source. It reports the same verdicts the
CLI does, because both call the same deterministic scorer:

| Source | Evidence sufficiency | Gate decision |
| --- | --- | --- |
| `incomplete` | 28% (insufficient) | `gather-more-evidence` |
| `complete` | 64% (partial) | `gather-more-evidence`, naming `RateTable.cs` and `BatchSettler.cs` as absent |

The result to demonstrate is not the percentage. It is that the agent declines to
name a root cause and says which evidence class is missing instead.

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
3. `context_open_review` returns a loopback URL and a sufficiency link label.
4. Approval requires a real action in the review UI or interactive CLI.
5. `context_receipt` reports the exact current decision and binding.

## Publish to the Agency marketplace

This repository is not currently published. Agency marketplace publication is a
repository contribution workflow; there is no `agency publish` command.

1. Choose a release version, update the source metadata consistently, and run
   `npm ci`, `npm run build`, `npm run typecheck`, and `npm test`.
2. Confirm that `dist\context-overflow` contains `plugin.json`, `mcp.json`,
   `agency.json`, `skills`, `runtime`, `client`,
   `com.github.copilot\extensions\context-overflow`, `LICENSE`, and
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
| `packages\core` | Contracts, provenance, evidence sufficiency, profile escalation and the evidence gate |
| `packages` | Intake, classification, evidence, reduction, retrieval, review, and evaluation libraries |
| `packages\casefile` | Portable, hash-verified case files: export, verify, diff, issue, replay |
| `apps\cli` | Local command-line workflow: `ask`, `gate`, `demo` and the `attack` harness |
| `apps\preview` | Loopback review UI |
| `apps\plugin` | MCP server and approved Copilot handoff (optional; `ask` needs none of it) |
| `fixtures\ask` | The two `ask` demo pastes: one noisy but complete, one missing its cause |
| `skills\prepare-context` | Instructions used by Copilot and Agency |
| `apps\plugin\copilot-extension\context-overflow` | Source for the app-native review canvas and durable-write evidence gate; copied only into the built plugin |
| `.github\plugin\marketplace.json` | Local Copilot marketplace pointing at the built artifact |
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

Built for the **Microsoft Global Hackathon 2026**. This is a prototype: not a
Microsoft product, not an official offering, and not supported or serviced by any
product team. Interfaces, schemas, scoring weights and stored case formats may
change without notice. See [NOTICE](NOTICE) for project status, scope limits and
third-party attributions.

It processes whatever content you give it. It does not classify, redact or protect
sensitive data, and it is not a data-loss-prevention boundary.
