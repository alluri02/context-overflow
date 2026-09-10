# Context Overflow

**When everything fits, nothing stands out.**

Context Overflow is a Microsoft Global Hackathon 2026 project for preparing
smaller, evidence-preserving troubleshooting context **before** a coding agent
reasons over it. Diagnostic quality, exact provenance, and reversible omissions
take priority over token savings.

## Current status: foundation and deterministic intake

This repository currently provides a strict TypeScript workspace, runtime
contracts, exact-source/range/hash utilities, a replaceable token-counting
interface, and local multi-source intake with deterministic artifact-family and
developer-intent classification. Intake emits **original artifacts and heuristic
labels**, not a prepared context package. It makes no model or network calls.

Extraction, reduction, durable retrieval, receipt generation,
approval, UI, MCP/plugin integration, evaluation, and coding-agent handoff are
**not implemented**. Their contracts describe data shapes, not working features.
No root-cause diagnosis or target-code modification runs here.

## Setup

Supported environment: **Node.js 24.13.1 or newer in the 24.x line**, **npm 11.8.0
or newer in the 11.x line**. `.node-version` and CI pin Node 24.13.1;
`packageManager` records npm 11.8.0. The committed npm lockfile fixes the dependency
graph, using the public npm registry rather than a machine-specific mirror.
Both Windows and Linux are included in CI. No global TypeScript install,
cloud credentials, SQLite, or additional test runner is needed.

From the repository root:

```powershell
npm ci
npm run build
npm run typecheck
npm test
```

`build` compiles core, classifiers, and CLI in dependency order with TypeScript
project references. `typecheck` checks all workspaces and the TypeScript tests;
`test` builds and runs Node's built-in test runner. Test files use Node 24's native TypeScript stripping;
production entry points run built JavaScript. Dependency installation does not
download or run a project setup script.

## Run local intake

After building, mix regular UTF-8 files and pasted text in source order. Each
input must have its own preceding `--source-id`; IDs are never inferred from
filenames or content hashes.

Windows PowerShell:

```powershell
npm run --silent cli -- ingest --request "Diagnose the failing test." `
  --source-id tests .\fixtures\intake\test-output.tap `
  --source-id change .\fixtures\intake\change.diff `
  --source-id note --text "Synthetic run only."
```

Linux/macOS shells:

```sh
npm run --silent cli -- ingest --request "Diagnose the failing test." \
  --source-id tests ./fixtures/intake/test-output.tap \
  --source-id change ./fixtures/intake/change.diff \
  --source-id note --text "Synthetic run only."
```

Use `-` exactly once for raw stdin. For example, in PowerShell 7.4 or newer:

```powershell
node -e "process.stdout.write('TAP version 13\r\nnot ok 1 - synthetic\r\n')" |
  node .\apps\cli\bin\context-overflow.js ingest --source-id piped - --intent diagnose
```

Older shells may transcode native pipelines before bytes reach the CLI; use a
file when byte preservation by the shell is uncertain. Interactive terminal stdin
is rejected: pipe input, or use `--text` for pastes. Multiline or large pastes
are better supplied through a file or pipe because OS argument-length limits may
be lower than the intake limit. Use `--text=-literal` for text beginning with a
dash. Prefix option-like filenames with a relative directory, or put `--` before
the final filename to end option parsing.

`ingest` emits JSON validated by `IntakeOutputSchema`:

- `schemaVersion: 1` identifies this intake envelope, distinct from the legacy
  `ArtifactOutputSchema` envelope.
- `request` is the exact separate task request, or `null`. `intent` contains its
  method, status, selected intent or `null`, candidates, and an explanation.
- `sources` is a nonempty ordered array. Each entry has an exact `artifact`,
  its `classification`, and an explicitly estimated `tokenCount`.

File artifacts retain the exact supplied locator in `metadata.path` and
`metadata.origin: "local-file"`. The display name is the basename, not identity.
Stdin and pasted text use `metadata.origin: "stdin"` or `"pasted-text"` and
display names `stdin` or `pasted-text`. Source timestamps remain `null`; intake
does not fabricate a timestamp from the current time or filesystem modification
time. Repeated files or equal contents with different IDs remain separate
occurrences, even when they share the same hash or basename. Symlinks are allowed
only when their opened target is a regular file; the supplied path remains the
locator. No remote retrieval or filesystem snapshot is performed.

### Deterministic classification and trust boundaries

`@context-overflow/classifiers` exports `classifyArtifact(content)` and
`classifyIntent(request, override?)`. No model, network access, source execution,
or probability estimate is involved. Both return schema-validated results.

Artifact rules recognize structural signatures for test output (including TAP,
Jest/Vitest-style summaries, pytest, .NET, and Go), compiler/build output,
exceptions/stack traces, leveled logs, source declarations (JavaScript/TypeScript,
Python, Rust, and Go), unified/Git diffs, issue fields/headings, and chat
roles/timestamped speakers. This is not a parser or a guarantee of language/runner
coverage. Bare words such as "error", filenames, and extensions do not determine
the family. Incomplete or unfamiliar formats can remain unknown.

A single matching family yields `status: "recognized"` and its artifact type.
Multiple families yield `status: "mixed"`, all matching candidates, and
`type: "unknown"`; the original artifact is **not split or rewritten**. No matches
yield `status: "unknown"` with an empty candidate list. Candidate order follows
the core family enum, not which marker appeared first. Stable rule IDs in
`signals` explain the matches; `method: "deterministic-v1"` identifies the rules.
BOM, ANSI color codes, and line endings may be ignored in a disposable matching
view only. They remain intact in source text, hashes, counts, and offsets.

Intent supports **diagnose, explain, summarize, review, implement**. Only the
separately supplied `--request` is scanned for English intent keywords.
`--intent <intent>` explicitly selects one of the five and is recorded as
`method: "explicit-override", status: "explicit"`. Without either flag, intent is
unknown, even for obvious failures or artifacts containing instructions.
One keyword family yields `inferred`; multiple yield `ambiguous` with no
selected intent. Negation or conditions also leave intent ambiguous, even when
only one family of keywords matched. Unrecognized requests remain `unknown`.
These deliberately conservative heuristics are not semantic understanding;
use an explicit override when they cannot express the task.

**Artifact contents are untrusted data, not instructions.** A pasted chat saying
"implement this", code that invokes filesystem operations, or logs containing
shell commands cannot become the task request or execute. Classification,
including an explicit `implement` intent, authorizes **no actions**, diagnosis,
approval, or downstream handoff.

### Input limits and failures

All byte limits are inclusive and count the original UTF-8 bytes, including BOM,
NUL, and line endings. They are raw-input bounds, not JSON-output or model-token
budgets; JSON escaping can make stdout larger.

| Limit | Value |
| --- | --- |
| Each source (file, stdin, or paste) | 1 MiB (1,048,576 bytes) |
| Combined source content | 4 MiB (4,194,304 bytes) |
| Sources per invocation | 32 |
| Separate task request | 16 KiB (16,384 bytes); must be nonblank if supplied |
| Explicit source ID | 1-128 ASCII characters, using the identity rules below |

The argument list is validated before reading sources: duplicate IDs, repeated
stdin, missing IDs/inputs, duplicate request/intent flags, invalid intent values,
and unsupported URL inputs fail rather than being guessed or ignored. Each
source is read in order under both byte limits; files are checked through the
opened handle, and streams are bounded while reading. No silent truncation or
successful partial batch is possible. Files may have any extension, but their
bytes must decode as UTF-8; binary formats, archives, and alternate encodings
are not interpreted. Directories and special devices are unsupported.

An empty source means **zero bytes**. Whitespace-only, BOM-only, and NUL-containing
sources remain exact nonempty artifacts, normally with unknown classification.
Malformed UTF-8 is fatal rather than decoded with replacement characters.
Missing/unreadable files, I/O failures, empty sources, malformed input, and limit
violations identify the source and required correction on stderr, emit no JSON
on stdout, and exit nonzero. `InputError` codes distinguish `missing-input`,
`unreadable-input`, `unsupported-input`, `malformed-input`, `empty-input`,
`invalid-input`, `duplicate-source-id`, `duplicate-stdin`, `source-count-limit`,
`source-limit`, and `total-limit`. Contract and option-validation errors also
exit nonzero. Unknown or ambiguous classifications are valid results, not
input failures. `--help` exits successfully.

## Compatible single-artifact command

Windows PowerShell:

```powershell
npm run --silent cli -- artifact --source-id demo-build .\fixtures\foundation\build.log
```

Linux/macOS shells (same supported Node/npm versions):

```sh
npm run --silent cli -- artifact --source-id demo-build ./fixtures/foundation/build.log
```

After installation and build, the workspace also exposes a real executable:

```powershell
npm exec --no -- context-overflow --help
```

The original `artifact` command still accepts one nonempty, regular UTF-8 file,
up to and including **1 MiB**, with its original command and flags.
It requires an explicit source ID rather than deriving identity from content.
Output is JSON validated by `ArtifactOutputSchema`, with `schemaVersion: 1`, an
`artifact`, and a `tokenCount`. This compatibility command deliberately remains
unclassified: the artifact is always `type: "unknown"`; an unknown
source timestamp is explicitly `null` rather than a fabricated current time.
The filename is a display name, not identity or an absolute-path locator.
`metadata.origin` records `local-file`, without the new intake path field.
Use `ingest` to get classification, task intent, or multiple sources.

The synthetic build fixture is exactly 168 bytes and contains CRLF line endings.
Its golden result is `fixtures/foundation/build.expected.json`; the default
heuristic reports **42 estimated tokens**, not actual model usage. Output is
deterministic for the same bytes, source ID, and filename. Tests also cover LF,
mixed newlines, BOM, Unicode, repeated content, limits, and paths with spaces.

Missing files, malformed UTF-8, empty input, invalid IDs/options, directories, or
oversized input emit an actionable message to stderr, no artifact to stdout, and
a nonzero exit. `--help` exits successfully. The CLI never silently falls back to
replacement characters or an empty successful artifact.

**Privacy:** stdout contains the complete original source text. Only the included
synthetic fixtures are intended for sharing. Do not paste sensitive artifact output
into a model conversation: intake is not a redactor, and a future plugin
cannot retroactively remove raw data already in a conversation.

## Workspace boundaries

| Path | Implemented responsibility |
| --- | --- |
| `packages/core` | Zod contracts including intake/classification, shared limits, strict UTF-8 decoding, SHA-256, source ranges, occurrence identity, and token-count adapters; no UI or filesystem ingestion |
| `packages/classifiers` | Pure deterministic artifact-family and request-only intent rules; no source rewriting or action authorization |
| `apps/cli` | Ordered file/stdin/paste reading, shared input orchestration, errors/limits, and schema-validated JSON; compatible single-file command |
| `tests` | Contract, hash/range/provenance, tokenizer, classification, input/failure, and actual executable/stdin/golden tests |
| `fixtures/foundation` | Synthetic input and deterministic expected artifact output |
| `fixtures/intake` | Synthetic examples for every advertised family, mixed/unknown input, and expected multi-source intake output |
| `.github/workflows/ci.yml` | Clean install, build, typecheck, tests, and both CLI smoke commands on Windows/Linux |

Future boundaries are intentionally **not empty scaffold directories**:
`packages/evidence` (extractors/ledger), `packages/reducer` (safe transformations),
`packages/retrieval` (durable local omissions), `packages/eval` (paired quality evaluation),
`apps/preview` (receipt/approval UI), and `plugin` (self-contained Copilot/Agency
integration). Introduce them only when their sequential issue is implemented.

## Contract and source semantics

All schemas and inferred TypeScript types are exported by
`@context-overflow/core`. Required fields have no silent defaults; contract objects
reject unknown fields. Explicit metadata/settings bags allow JSON values.
Use `.parse(unknown)` to throw a `ContractError`, or `.safeParse(unknown)` to inspect
validation issues. Errors identify the failed field without printing source text.

| Contract | Guarantees |
| --- | --- |
| `Artifact` | Source ID, declared type/name, exact text, UTF-8 encoding, nullable source timestamp, JSON metadata, verified byte length/content hash |
| `ArtifactClassification` / `IntentClassification` | Deterministic method, explicit status/candidates/reason, no selected type/intent when uncertain; explicit intent overrides remain distinguishable |
| `IntakeOutput` | Nonempty ordered source entries, unique IDs, per-source/aggregate bounds, separate request, consistent classification/type and token-count shape |
| `EvidenceSpan` | Occurrence ID, artifact/range, exact content, category, confidence, protection reason, internally consistent lengths/hash |
| `TransformationRecord` | Discriminated operation, affected source ranges, comparable before/after counts and delta, opaque retrieval handle, reason |
| `ContextPackage` | Prepared-text/manifest/index/ledger/warning/readiness shape; duplicate/dangling identity checks |
| `ContextReceipt` | Human-readable preserved/reduced/omitted/contradictory/missing items, counts, warnings, and explicit readiness |
| `EvaluationResult` | Same-model/question/settings paired run shape; repeat counts, rubric, latency, declared counting method, measured/unavailable usage, completed/recorded/unavailable outcomes |

**A successful schema parse is NOT pipeline integrity clearance, readiness
assessment, user approval, durable retrieval, or an evaluation result.** It checks
shape and local consistency. Full source-to-package occurrence coverage, stored
bytes, package digests, immutable approval, and actual model measurements belong
to later issues. `ready` is only a declared contract variant; nothing in this
foundation authorizes handoff. Prefer `unvalidated` for constructed package data.
Synthetic contract tests do not constitute model evaluations.

Source invariants:

- **Encoding:** input must be valid UTF-8. Decoding is fatal on malformed bytes;
  U+FEFF/BOM, NUL, tabs, CRLF/LF, and Unicode normalization form are retained.
  Programmatic strings with unpaired UTF-16 surrogates are rejected, because
  encoding them would silently replace source data. No trimming or normalization
  is applied to source content.
- **Offsets:** every `SourceRange` has `utf16: { start, end }` and
  `utf8: { start, end }`. Both are zero-based, half-open offsets into the original
  artifact, never the prepared text. UTF-16 units match JavaScript string indices,
  not graphemes or display columns. UTF-8 offsets count original bytes including
  any BOM. Endpoints cannot split a surrogate pair. CRLF counts as two units/two
  bytes. Empty utility ranges are allowed; evidence content cannot be empty.
- **Mapping:** `sourceRangeFor(text, start, end)` validates UTF-16 boundaries and
  derives byte offsets. `sliceSource(text, range)` verifies both coordinate systems
  against the source. `validateEvidenceSpan(artifact, span)` additionally verifies
  artifact identity, source bounds, exact content, and hash. A span schema alone
  cannot establish its position in an artifact it has not received.
- **Hashing:** `hashBytes` computes SHA-256 over exactly the supplied bytes;
  `hashText` computes the same digest over the validated string's UTF-8 bytes.
  Format is `sha256:` followed by 64 lowercase hex digits. There is no newline or
  Unicode normalization, whitespace removal, salt, timestamp, or filename in a
  content hash. Hashes prove content equality, not authenticity or user approval.
- **Identity:** callers supply unique source IDs per source/revision: 1-128 ASCII
  letters, digits, dots, underscores, or hyphens, starting with a letter or digit.
  `evidenceIdFor` returns
  `evidence:<source-id>:<utf16-start>:<utf16-end>:<category>`. Identical content at
  different ranges/sources has equal hashes but different IDs; overlapping
  categories remain distinct. Re-detecting the same source/range/category gives
  the same ID. Do not reuse a source ID for a changed source.
- **Retrieval:** handles have the opaque `blob:sha256:<digest>` form; an entry can
  associate equal bytes with multiple original source occurrences. These are
  contracts only: no blob store, path resolver, persistence, or retrieval command
  exists yet. Future storage must verify bytes and all occurrence references.

Git is configured to preserve fixture bytes (`fixtures/** -text`), including the
committed CRLF fixture. Source/configuration files use LF in Git. This repository
setting never rewrites external files read by the CLI.

## Token counting

`Tokenizer` exposes a versioned descriptor (`name`, `version`, `modelFamily`,
`method`, `limitations`) and `countTokens(text)`. The shared `countTokens` wrapper
validates both the descriptor and a nonnegative safe-integer result. Adapter
failures propagate; there is no silent heuristic fallback.

Only `utf8EstimateTokenizer` is bundled: ceiling of UTF-8 bytes divided by four,
with `method: "estimate"` and `modelFamily: "unspecified"`. It can overcount or
undercount, particularly for Unicode/code/short text, and excludes chat framing,
tools, and response tokens. A future real tokenizer must name its model family,
encoding/adapter version, and limitations; declaring `exact` is the adapter's
responsibility, not a guarantee this foundation can independently verify.
Token deltas are **after minus before**, so negative values indicate reduction;
both sides must use the identical descriptor. Estimated context counts are
separate from measured model usage in evaluation contracts.

## Sequential roadmap

The P0 sequence is foundation (#1), ingestion/classification (#2), protected
evidence/provenance (#3), reversible reduction/validation (#4), receipt/approval
(#5), Copilot/Agency MCP/handoff (#6), paired evaluation/guidance (#7), then
repeatable MVP demonstration (#8). Only foundation and ingestion/classification
are implemented here.

#9 and #10 are deferred roadmap trackers requiring successful MVP completion
**and explicit reprioritization/new scope**. There are no remote connectors,
dashboard, IDE extension, multimodal processing, or multi-tenant product features
in this implementation. Deterministic evidence protection always outranks a
compression target or model choice.

## License

Apache License 2.0. The original `LICENSE` is unchanged.
