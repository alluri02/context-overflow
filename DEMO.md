# The five-minute demo

> **A stronger model cannot compensate for missing evidence.**

A recording of this exact run is committed at
[`docs/context-overflow-demo.mp4`](docs/context-overflow-demo.mp4).

![Context Overflow title card](docs/demo-title.png)

Everything below runs offline, deterministically, with no network and no model
call. Nothing is self-scored and nothing is fabricated at runtime.

```powershell
npm ci
npm run build
npm run demo
```

Add `--out .\demo-run` to keep the workspace, or `--json` for a machine report.
The command exits nonzero if any tampered case is accepted.

## What the demo does not claim

The two model answers in steps 2 and 5 are **authored recorded transcripts**,
labeled as such in every line of output and in the machine report. The demo never
calls a model. It does not prove anything about any model's quality. For real
paired model measurement, use `context-overflow eval --live`, which is a separate,
explicitly capped consent boundary over immutable synthetic fixtures. See
[EVALUATION.md](EVALUATION.md).

What the demo *does* prove, live and locally, is everything else: the sufficiency
arithmetic, the named-but-absent detection, the evidence flip when the named file
is supplied, the integrity contract under attack, and the verified case file.

## The script

### 1 · A real failure dump lands in your lap *(15s)*

`worker.log` — 713,935 UTF-8 bytes, 11,088 lines, ~178,000 estimated tokens, plus
the CI test output that came with the bug.

Early in the run there is a loud, plausible error: `HttpRequestException`, status
503, retried three times. Eight thousand lines later, and only then, the batch
actually fails.

Don't say "token", "cost" or "compression" here. Nobody cares yet.

### 2 · Baseline: a frontier model answers from the whole dump *(45s)*

It blames the 503s and the deprecated configuration key. It is fluent, specific
and **wrong** — the 503s recovered on the third attempt.

Nothing in the raw dump told anyone that the cause was missing.

### 3 · Context Overflow scores the evidence instead of the tokens *(45s)*

```text
Evidence sufficiency: 43% — the inner exception this failure points at is not
present in the context you provided.
```

Four of six required evidence classes are absent or partial. The trace declares a
causal link (`--->`) and the inner exception it points at was rotated out of the
file. Context Overflow refuses to say the cause is here, and it names the one
artifact that would contain it:

```text
Named in the evidence but absent from the context:
  - /src/Payments.Settlement/BatchSettler.cs
  - /src/Payments.Worker/CheckoutWorker.cs
  - /var/log/payments/settlement-inner-8f2c1.txt
```

Gate: `gather-more-evidence`. Note also that the mixed-family worker log is **not
reduced at all** — an unrecognized source is never compressed.

### 4 · Supply the one piece of evidence it named *(30s)*

Supply `settlement-inner-8f2c1.txt` and prepare again.

```text
Evidence sufficiency: 43% -> 92% (+49)
Resolved: failure-location, causal-chain, implicated-source, reproduction
```

The declared causal link now resolves to a failure type that is actually present:
`System.FormatException`. One artifact, forty-nine points.

### 5 · Same model, same question, prepared case *(60s)*

The recorded answer over the prepared case names the real cause —
`RateTable.Parse` using `InvariantCulture` for an `es-MX` batch — cites its
evidence, and explicitly dismisses the 503s as unrelated.

The case file that carries it is about **3,300 estimated tokens** instead of
**178,000**. That is not compression. It is the evidence, with provenance, that
the dump never isolated.

### 6 · Attack the evidence contract *(30s)*

Six vectors, run against a private copy of the case. All six refuse:

```text
REFUSED  elide-protected-span     [source-coverage]  Retained text is not exactly the original source range…
REFUSED  rewrite-protected-span   [source-coverage]  …
REFUSED  tamper-source-blob       [corrupt-record]   Stored bytes do not match the requested content hash…
REFUSED  tamper-omission-blob     [corrupt-record]   …
REFUSED  tamper-case-root         [corrupt-record]   …
REFUSED  forge-package-record     [invalid-package]  …

Fail-closed: 6 refused, 0 not applicable, 0 accepted.
```

![Six attack vectors, all refused](docs/demo-attack.png)

The first vector is the important one: it compresses away a protected evidence
span while keeping the payload length identical. The pipeline still refuses.

### 7 · Ship the case file, not the log dump *(30s)*

```powershell
npm run --silent cli -- casefile verify batch-88213.case.json
npm run --silent cli -- casefile issue  batch-88213.case.json --out bug.md
npm run --silent cli -- casefile replay batch-88213.case.json
```

Eleven verification checks: schema, body digest, evidence hashes, evidence
identity, source membership, omission membership, sufficiency arithmetic,
sufficiency derivation, gate consistency, evidence digest and replay digest. Any
mismatch rejects the whole bundle.

The issue body leads with the sufficiency score and the table of required
evidence, lists what the failure names but the case lacks, quotes the cited
occurrences with their hashes, and ends with the commands to verify it.

`casefile diff` compares the 43% case to the 92% case and reports exactly which
requirements a single fetched file resolved.

### 8 · Close *(15s)*

> A stronger model cannot compensate for missing evidence.

Then hand a judge their own log:

```powershell
$store = ".\.context-overflow"
$r = npm run --silent cli -- prep --json --store $store --intent diagnose --source-id theirs .\their.log
$case = ($r | ConvertFrom-Json).caseHandle
npm run --silent cli -- review start --store $store --case $case
```

Offline, deterministic, on their machine.

## Recording the video

```powershell
npm run demo -- --out .\demo-run --json > .\demo-run\demo.json
npm run demo:video -- --out .\demo-run\context-overflow-demo.mp4
```

`scripts\demo-video.mjs` runs the demo, replays its exact output through ffmpeg's
`drawtext` filter and writes a self-contained MP4. It requires `ffmpeg` with
`libfreetype` on `PATH` and a monospace font; pass `--font <path-to-ttf>` to
override the detected one. Use `--fps`, `--width`, `--height` and `--speed` to
adjust. Nothing is uploaded.
