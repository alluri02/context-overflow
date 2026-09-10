# Context Overflow

**When everything fits, nothing stands out.**

Context Overflow is a Microsoft Global Hackathon 2026 project for preparing
smaller, evidence-preserving troubleshooting context **before** a coding agent
reasons over it. Diagnostic quality, exact provenance, and reversible omissions
take priority over token savings.

## Current status: reversible preparation and fail-closed integrity

This repository currently provides a strict TypeScript workspace, runtime
contracts, exact-source/range/hash utilities, a replaceable token-counting
interface, and local multi-source intake with deterministic artifact-family and
developer-intent classification, deterministic protected-evidence extraction,
conservative reversible reduction, durable local retrieval, and independently
anchored whole-pipeline validation. `prep` emits a complete rendered payload only
after validating the persisted case, every protected occurrence, source/output
coverage, transformation provenance and all referenced stored bytes. Original
snapshots and detailed diagnostic records stay local, separate from that payload.

Receipt generation, approval, UI, MCP/plugin integration, evaluation, and
coding-agent handoff are **not implemented**. Their existing contracts describe
shapes, not working features. No model/network calls, root-cause diagnosis or
target-code modifications run here. Integrity-valid and basically ready do not
mean evidence-complete or user-approved.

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

`build` compiles core, classifiers, evidence, retrieval, reducer, and CLI in dependency order with TypeScript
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

## Extract protected evidence

`extract` accepts the **same inputs, ordering, request/intent flags and limits as
`ingest`**, through the same input orchestration. It reads and classifies sources
before extracting; stdin is still raw source text, not a serialized intake JSON.

Windows PowerShell:

```powershell
npm run --silent cli -- extract --request "Diagnose the failing test." `
  --source-id build .\fixtures\foundation\build.log `
  --source-id change .\fixtures\intake\change.diff
```

Linux/macOS shells:

```sh
npm run --silent cli -- extract --request "Diagnose the failing test." \
  --source-id build ./fixtures/foundation/build.log \
  --source-id change ./fixtures/intake/change.diff
```

The filesystem-independent `@context-overflow/evidence` package exports
`extractEvidence(intake: IntakeOutput): EvidenceLedger` and `EvidenceLimitError`.
Shared schemas and types remain in `@context-overflow/core`:
`ExtractionInputSchema`, `EvidenceLedgerSchema`, `EvidencePrioritySchema`,
`ExtractionWarningSchema`, and `EVIDENCE_LIMITS`. `ExtractionInputSchema` accepts
the existing intake envelope, preflighting byte/count bounds before nested
hashing. No new external dependency, source execution, filesystem access or
model is involved in extraction.

### Ledger contract and verification

| Field | Meaning |
| --- | --- |
| `schemaVersion` / `method` | `1` / `deterministic-v1`, identifying the extraction envelope and rule set |
| `intake` | The complete validated intake snapshot, including exact source artifacts, their IDs/hashes/locators, classifications, token counts, separate request and intent |
| `evidence` | Ordered foundation `EvidenceSpan` occurrences with exact content, artifact ID, UTF-16/UTF-8 range, category, confidence, protection reason and original UTF-8 content hash |
| `ranking` | One `evidenceId`, integer `priority` from 0-100, and explanation per occurrence, in evidence order; higher numbers indicate display priority, not probability |
| `warnings` | Explicit extraction uncertainties, each with a code, warning severity, message, and independently bounded original-source reference |

Sources retain intake order, not alphabetical ID or hash order. Evidence is ordered
by source, UTF-16 start, UTF-16 end, then the foundation category enum order.
Repeats at different positions or in different sources have distinct occurrence
IDs even when hashes match. Overlaps, including identical ranges with different
categories, remain protected. Multiple rules detecting the **same source, range
and category** combine sorted protection reasons and the maximum heuristic
confidence; that is not content-based deduplication.

Intent only changes `ranking` metadata. It never changes protected membership,
order, content, offsets, hashes, IDs or confidence. Confidence and priority are
deterministic heuristics, **not calibrated probabilities**, root-cause judgments,
relevance guarantees, or permission to omit lower-priority spans.

`EvidenceLedgerSchema.parse(unknown)` validates local span hashes/IDs/lengths,
unique identities, ordering, complete ranking references, and every evidence and
warning reference against the embedded original sources. It also requires explicit
warnings for mixed/unknown sources and sources without recognized evidence.
`validateEvidenceLedger(originalIntake, unknownLedger)` additionally compares
the ordered artifact snapshots, including metadata/locators, with independently
supplied originals. A self-consistent rehashed replacement cannot pass against a
different original. Ranking and task intent are not source-authenticity proofs.

For a validated `intake` envelope:

```ts
import { EvidenceLedgerSchema, validateEvidenceLedger } from "@context-overflow/core";
import { extractEvidence } from "@context-overflow/evidence";

const ledger = extractEvidence(intake);
const decoded = EvidenceLedgerSchema.parse(JSON.parse(JSON.stringify(ledger)));
validateEvidenceLedger(intake, decoded);
```

Extraction does not mutate its input. The returned snapshot can be serialized
and checked later; it is not an immutable approval artifact. Preserve the original
source/revision IDs and revalidate after deserialization or modification.
Malformed, missing, duplicate, out-of-bounds, surrogate-splitting, incorrectly
mapped, or content/hash-inconsistent references throw errors, never silently
disappear.

### Deterministic evidence scope

All rules scan original source content, including mixed/unknown sources. Classifier
matching views and classifier signal IDs are **not** used as evidence offsets or
evidence identities. ANSI-free diagnostic views are used only for whole-line
recognition; their offsets never become evidence coordinates.

| Category | Recognized structural evidence |
| --- | --- |
| `error-message` | Complete error/fatal diagnostic lines, compiler errors, exception messages, panic lines and pytest `E` diagnostics |
| `exception-type` | Exact qualified names ending in `Error` or `Exception`, including standalone names and names nested in messages/code |
| `stack-frame` | V8/Java/.NET `at` frames, Python `File` frames and traceback headers, Go-style path/line frames, and explicit trace elision markers |
| `failing-test` | Failing TAP, pytest, Jest-style, .NET and Go entries, plus cross-marked failure lines |
| `path` | Slash/backslash paths, quoted paths with spaces, and recognized source/configuration filenames; local locators are never resolved or read |
| `line-number` | Path-attached line/column coordinates, explicitly labeled line/column numbers and old/new unified-hunk starting lines |
| `timestamp` | ISO-style date/time tokens and bracketed transcript/log clocks; syntax matching does not assert a valid calendar date or timezone |
| `identifier` | Labeled request/trace/span/correlation/build/run IDs, commits/error codes, UUID-shaped IDs, full 40/64-hex revisions and compiler/runtime diagnostic codes |
| `version` | Semver-shaped values with optional `v`, prerelease/build suffixes, and explicitly labeled runtime/package versions |
| `command` | `Command:`/`Run:` entries, shell/PowerShell prompt lines, and recognized developer-tool commands (including inline commands); never executed |
| `code` | Complete sources with a source-family candidate, fenced bodies (up to three leading spaces, allowing a source-leading BOM), single-backtick content and source lines immediately following Python frames |
| `diff` | Complete sources with a diff-family candidate, fenced diff/patch bodies, unified hunks and partial/unsupported hunk headers |

Code/diff family candidates conservatively protect the **whole original artifact**,
even when its classification is mixed; nested code/fence/hunk spans can overlap it.
There is no semantic relevance filter. Physical diagnostic lines exclude their
line terminator but retain original indentation, BOM, NUL, ANSI decoration and
Unicode. Multiline code/diff bodies retain the exact newlines within their ranges.
Qualified names, coordinates and other subspans point into the original text;
nothing is trimmed, normalized, synthesized or rewritten in an occurrence.

These are bounded recognizers, not complete language, shell, log or diff parsers.
Unfamiliar formats can contain unrecognized evidence, and a trace cut at an
otherwise valid frame boundary may not reveal that it is truncated. Recognized
partial frames/elisions, Python tracebacks without a recognized terminal
exception, unclosed fences, unsupported hunk headers and hunk row-count
mismatches produce explicit warnings while retaining available evidence:
`truncated-stack-trace`, `unterminated-code-fence`, or `incomplete-diff`.
Mixed/unknown families produce `unclassified-source`; any source with zero spans
produces `no-recognized-evidence`, including a recognized informational log.
The complete source always remains in `intake`.

The authored synthetic oracles in `fixtures/evidence/cases.json` specify protected
text, occurrence ordinals and categories independently of the extractor. They
cover all twelve categories and eight known artifact families, plus unknown/BOM
and decorated-diagnostic regressions. Provenance is checked
independently using original byte slices and SHA-256, with separate repeated,
near-duplicate, overlap, truncation, Unicode and malformed-reference cases.
**100% expected recall on these fixtures is not a universal recall guarantee.**

### Extraction bounds and non-guarantees

In addition to the inclusive intake bounds, extraction and ledger parsing enforce:

| Limit | Value |
| --- | --- |
| Protected occurrences per batch | 65,536 |
| Combined evidence content | 16 MiB of UTF-8, counting each overlapping occurrence separately |
| Uncertainty warnings | 4,096 |
| Each protection/priority reason or warning message | 1,024 UTF-16 units |

An indexed original-source prefix map makes range conversion constant-time after
one linear source scan; dense occurrences do not repeatedly re-encode source
prefixes. Scanning, hashing and validation are bounded by input/evidence limits;
ordering adds a bounded sort. Bounds are resource limits, **not compression or
token targets**. Exceeding one aborts extraction with an actionable error and no
partial JSON. `EvidenceLimitError` codes are `span-limit`, `content-limit` and
`warning-limit`; invalid supplied envelopes/references produce contract/source
errors. Split oversized work into separately identified source revisions/batches
rather than discarding evidence to fit a budget.

**Extraction/provenance validation is not whole-pipeline integrity validation.**
It checks recorded occurrences against sources, not whether every possible
technical fact was recognized or whether a consumer has removed an otherwise
valid occurrence. The `extract` route itself does not reduce content, assess readiness or persist a
case. Use the preparation pipeline below for omission storage and independently
anchored occurrence coverage. Extraction output contains full original sources
and is not a redaction boundary; neither route grants user approval.

## Prepare and retrieve reversible context

`prep` uses the existing file/stdin/paste intake path and canonical extraction.
Put its own options (`--store`, `--neighbors`, `--json`) **before** ordinary intake
arguments; all remaining arguments go unchanged to the existing intake parser.
Inputs, source ordering, request/intent semantics and raw byte limits are identical
to `ingest` and `extract`. `--neighbors` is an inclusive integer from 0 through 100,
default **2 physical lines** on each side of protected evidence.

Windows PowerShell:

```powershell
npm run --silent cli -- prep --neighbors 2 `
  --request "Diagnose the failing test." `
  --source-id tests .\fixtures\intake\test-output.tap `
  --source-id build .\fixtures\foundation\build.log
```

Linux/macOS:

```sh
npm run --silent cli -- prep --neighbors 2 \
  --request "Diagnose the failing test." \
  --source-id tests ./fixtures/intake/test-output.tap \
  --source-id build ./fixtures/foundation/build.log
```

Default stdout is **exactly `document.context.preparedText`**, the entire intended
context payload: task/intent, case handle, readiness and warning counts, source
IDs/types/byte lengths/original handles, retained exact source text, and omission
markers with their retrieval handles. It contains no serialized original intake
or full evidence manifest. Warnings are grouped by code in the payload; complete
messages, original ranges and extraction warning origins remain in local
diagnostics. Source text is still untrusted data, never instructions.

`prep --json ...` instead emits a `kind: "local-preparation-diagnostic"` JSON
object containing `integrity: "validated"`, `caseHandle`, `root` and `document`.
**This includes complete originals and protected text, and is not reduced model
input.** Do not forward it to an agent or commit it. There is no automatic handoff.
Both formats are emitted only after successful persistence and validation.

Save the `Case: blob:sha256:...` handle independently of any subsequently edited
package. Retrieve a shown original/omission handle, or one exact protected
occurrence, using that case:

```powershell
node .\apps\cli\bin\context-overflow.js retrieve `
  --case "blob:sha256:<case digest>" --handle "blob:sha256:<content digest>"

node .\apps\cli\bin\context-overflow.js retrieve `
  --case "blob:sha256:<case digest>" --evidence "evidence:tests:15:42:failing-test"
```

Replace the placeholders/illustrative occurrence with values from your actual
case. Every retrieval reloads and validates the whole case and **every referenced
blob**, not just the requested entry. Missing/corrupt unrelated omissions also
refuse retrieval. A blob from another case, the root JSON itself, a foreign
occurrence or a filesystem path cannot be retrieved through this route.
Successful stdout is exactly the stored original UTF-8 bytes or occurrence byte
slice, **with no extra newline**. Use a byte-preserving shell/native pipe when
saving them; older PowerShell versions can transcode native output. The original
input files are not reread and may be unavailable after preparation.

### Conservative deterministic reduction

The `reversible-v1` policy is deliberately not a summarizer:

- Collapse profitable **consecutive exact repetitions of 1-16 complete physical
  lines**, including original line terminators. Keep a complete representative
  plus whole boundary copies covering at least the requested neighboring lines.
  Code/diff intervals and warning-referenced intervals are not collapsed.
- Fold only recognized successful lines (TAP `ok`, `PASS`, a small explicit
  heartbeat/health/success whitelist, and `Build succeeded.`), outside every
  protected occurrence and its configured neighbors. Fold only blank/separator
  lines as boilerplate. Other unique text, warnings and causal details stay visible.
- Keep mixed/unknown sources, sources with no recognized evidence, and complete
  source/diff-family artifacts whole. Nested code/diff spans remain exact and
  visible. Near-duplicate errors, timestamps, versions, IDs or altered newlines
  are not treated as exact repeats. No ranking threshold removes evidence.

Candidates are accepted only when their declared token delta is negative after
counting their actual final-ID omission marker (and retained representative for a
repeat). The complete rendered result must also be smaller; if context-dependent
tokenization erases the local savings, the full source is retained without
transformations.
Small or irreducible inputs may have zero reduction; no token target forces an
unsafe omission. There is no nonconsecutive/unbounded block matching, semantic paraphrasing,
timestamp stripping or general log-success inference.

Retained/omitted mappings form a complete, ordered, nonoverlapping partition of
each original source, including every newline. Each mapping's `source.range` is
in original UTF-16/UTF-8 coordinates; its `outputRange` uses the same coordinate
shape **in the full rendered payload**, covering exact retained text or a generated
omission marker. Synthetic framing is outside the source mappings.

Each omission has exactly one ordered `TransformationRecord`: operation,
affected original ranges, comparable token counts/delta, retrieval handle and
reason. For repetition, the first affected range is a visible representative and
the second is the entire contiguous omitted interval. `occurrenceCount` counts
that representative plus the omitted exact copies; additional retained boundary
copies are not counted as transformed. The entire omitted interval is retrievable
as one exact blob, and every protected repeat retains its distinct occurrence ID
and source position. Local transformation deltas need not add up for a nonadditive
tokenizer; the package total is recomputed over the complete rendered texts.

### Reusable preparation contracts

`@context-overflow/reducer` exports:

```ts
import { FileSystemStore } from "@context-overflow/retrieval";
import {
  planReduction, prepareContext, loadPreparedContext,
  validatePreparedContext, retrieveContent,
} from "@context-overflow/reducer";

const store = await FileSystemStore.open(".context-overflow");
const options = { neighborLines: 2 };
const candidate = planReduction(intake, options); // pure; NOT integrity clearance
const result = await prepareContext(intake, store, options);
await validatePreparedContext(intake, result.document, store, options);
const reopened = await FileSystemStore.open(".context-overflow", { create: false });
const loaded = await loadPreparedContext(reopened, result.caseHandle);
const target = loaded.document.context.retrievalIndex[0];
if (target) {
  const originalBytes = await retrieveContent(reopened, result.caseHandle, { handle: target.handle });
}
```

The optional final argument is a `Tokenizer`; loading/validation requires its
exact descriptor and implementation, with no substituted fallback.
`createPreparationRoot` and `caseHandleFor` support independent expectations.
`planReduction` returns `{ root, document, originalText, blobs }` without I/O.
Preparation/load return `{ integrity: "validated", caseHandle, root, document }`;
that tag describes that call, not an immutable approval token. Revalidate after
deserialization, editing or before consumption.

Core exports `ReductionOptionsSchema`, `PreparationRootSchema`,
`PreparedContextSchema`, `SourceMappingSchema`, `EvidenceCoverageSchema`, their
types, `DEFAULT_REDUCTION_OPTIONS` and `PREPARATION_LIMITS`. A preparation root
contains the complete ordered original intake, fixed method/version, policy
options and tokenizer descriptor. A prepared document contains the expected
`caseHandle`, foundation `ContextPackage` under `context`, complete `mappings`,
one `evidenceCoverage` per canonical occurrence and a full-payload `tokenChange`.
Its package ID is `context-<case digest>`; source/occurrence identities remain the
independent source IDs and exact ranges, never just content hashes.

Every coverage entry has `evidenceId`, `storage: { handle, range }` into its full
original-source blob, and `outputRange` for that exact occurrence if it is visible,
otherwise `null`. Full original blobs are retained even for fully displayed
sources. Content-addressed entries may share bytes across sources, but their
`sources` and `evidenceIds` preserve all distinct provenance. Detailed manifests
and these mappings are local data, not hidden uncounted parts of the payload.

### Fail-closed validation and the trust boundary

`validatePreparedContext(originalIntake, unknownDocument, store, options,
tokenizer?)` anchors the package to **independently supplied originals and policy**.
It rechecks classifications and request-only intent, re-extracts canonical evidence,
and compares complete occurrence membership/content/confidence/order. It separately
checks whole-source partitions, scalar-safe byte/character ranges, actual output
text, stored bytes/hashes, occurrence recovery and transformation counts. It also
replays deterministic preparation to reject deleted/moved/duplicated mappings,
changed markers/framing, foreign source IDs, omitted records, reordered/forged
operations, changed warnings/readiness, or misleading token counts.

`loadPreparedContext(store, expectedCaseHandle)` first verifies the root's bytes
against the **caller-pinned handle**, then validates the persisted package against
those anchored originals and policy. The package cannot choose its own trusted
replacement root. Self-consistent rehashed replacement sources, or removal of an
otherwise-valid protected occurrence, do not pass that boundary. Merely calling
a Zod schema, or `validateEvidenceLedger` against its own embedded snapshot, is
not equivalent.

Hashes prove equality to an expected root, not authenticity of the original
producer. Keep the initial case handle in a trusted caller/UI location. If a user
adopts a different root handle, that is a different case; there is no signature,
external authority or protection against a malicious same-user process that
controls the original inputs, trusted handle and store together. Results are not
immutable approvals or a redaction boundary.

### Durable local store

`@context-overflow/retrieval` exports `ContentStore` (the async `putBlob/getBlob`
and `putPackage/getPackage` interface), `FileSystemStore` and `StoreError`.
Filesystem operations stay in that package; policy/extraction are pure. The
default directory is `.context-overflow`, already ignored by the repository.
`--store <directory>` selects a dedicated custom directory, also initialized with
its own `.gitignore` containing `*` so its records are not added to Git.

On disk, version 1 uses:

```text
.context-overflow/
  .gitignore
  blobs/<64 lowercase hex digits>
  packages/<case-root digest>.json
```

Blob filenames are derived only from strictly parsed, fixed-length
`blob:sha256:<64 lowercase hex digits>` handles, never paths/URLs/source IDs.
Blobs contain exact UTF-8 source/omission bytes, or minified, schema-ordered root
JSON. Package records are minified schema-ordered `PreparedContext` JSON keyed by
the expected **case root**, not authenticated by a self-reported package hash.
They must pass independent policy/coverage validation on every load. Duplicate
JSON keys, altered encodings, trailing bytes, partial JSON and noncanonical
records fail rather than being silently rewritten.

Writes use private, exclusive temporary files, file `fsync`, atomic non-replacing
hard-link publication, cleanup and read-back verification. Existing unequal
bytes cause a conflict, never overwrite/repair. Readers use bounded regular-file
reads, digest checks and complete-record validation. Leftover `tmp-*` files from
a killed process are not records and cannot be addressed by retrieval handles.
The package is published last; partial cases cannot be used. POSIX directory
`fsync` is used where supported; Windows Node does not expose it. Ordinary process
restarts are covered; this is not a claim of universal power-loss durability.

Initialization rejects symlink/junction/redirected ancestors. Ordinary Windows
8.3 aliases are expanded one checked component at a time only when they remain
under the same parent with the same filesystem identity; the canonical store
path is then pinned. Operations recheck exact bigint directory/file identities
and real paths, reject nonregular/symlink entries, and use no-follow opens where
the platform provides them. Windows short-path compatibility and junction
traversal are exercised without requiring elevated file-symlink rights.
Node's portable filesystem API does **not** provide race-free capability-relative
opens against an actively hostile same-user process replacing ancestors mid-call.
Use an owner-controlled local filesystem with hard-link support, not an
attacker-writable or redirected store. POSIX directories must be private (0700);
on Windows the owner must provide appropriate local directory ACLs. Data is not
encrypted, secret-redacted, expired or remotely replicated.

### Warnings, readiness and explicit failure modes

Extraction warning origins are preserved in mapped message prefixes and their
exact source references:

| Extraction origin | Package warning |
| --- | --- |
| `unclassified-source` | `ambiguous-input` |
| `no-recognized-evidence` | `missing-evidence` |
| `truncated-stack-trace`, `incomplete-diff` | `truncated-input` |
| `unterminated-code-fence` | `malformed-input` |

Unknown/ambiguous independent intent also warns. Basic conflict checks detect
incompatible explicit `overall result: passed/failed/success/failure` or numeric
`exit code/status:` declarations **within one source**, optionally prefixed with
`INFO`/`[INFO]`. They reference the first incompatible pair per field and request
clarification of command/run boundaries; multiple legitimate runs can require
that clarification. This is not cross-source semantic contradiction detection.

`ready` means no currently recognized deterministic uncertainty. `needs-evidence`
means an incomplete/malformed/unclassified/unrecognized source or unclear task.
`blocked` means the basic singleton-declaration conflict needs clarification.
These statuses may accompany an integrity-valid, exactly recoverable package.
None guarantees completeness, diagnostic accuracy or approval. Invalid UTF-8,
intake/extraction limits, corrupt/missing data or provenance failure are instead
fatal: no successful package/payload/retrieval bytes are emitted.

In addition to intake/extraction bounds:

| Preparation/storage bound (inclusive) | Value |
| --- | --- |
| Physical lines across the batch | 262,144 |
| Neighbor lines per side | 0-100 (default 2) |
| Exact-repeat unit search | 1-16 complete physical lines |
| Transformations / source mappings | 4,096 / 8,224 |
| Retrieval entries / package warnings | 4,128 / 8,192 |
| Fully rendered payload | 8 MiB |
| Serialized root / generic blob | 32 MiB |
| Serialized local package | 128 MiB |

Limits abort the whole operation, not discard evidence. `PreparationLimitError`
codes are `line-limit`, `transformation-limit`, `payload-limit`, `record-limit`.
`IntegrityError` distinguishes invalid root/package, case mismatch, occurrence or
source coverage, stored content, transformation provenance, unsupported tokenizer
and unknown retrieval. `StoreError` distinguishes invalid handles, unsafe paths,
missing/corrupt records, size limits, write conflicts and I/O/lock failures.
CLI errors are actionable, nonzero and contain no raw source snippets; no telemetry
or network logging is performed. Input snapshots, diagnostic JSON and the payload
itself can contain secrets and must be handled accordingly.

### Curated reduction measurements

`fixtures/reduction/cases.json` contains compact, synthetic repeat recipes.
Tests expand them, independently count the **entire** original and prepared
rendered payload with the same declared byte estimator, reconstruct original
byte coverage, and enforce at least 40% reduction on each selected fixture:

| Fixture | Original estimate | Prepared estimate | Reduction |
| --- | ---: | ---: | ---: |
| `repeated-stack` | 2,000 | 219 | 89.05% |
| `successful-tests` | 1,895 | 204 | 89.23% |
| `unicode-log` | 1,223 | 226 | 81.52% |

These are `utf8-bytes-div-4` v1 **estimates**, model family `unspecified`, including
all task/source headers, readiness/warning summary and retrieval handles in both
rendered baselines. They are not real model-token usage, universal savings or
diagnostic-quality measurements. Diagnostic JSON and stored originals are
explicitly excluded because they are not the payload. No model evaluation runs.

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
Use `ingest` to get classification, task intent, or multiple sources; use `extract`
to additionally inspect protected evidence and provenance.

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
| `packages/core` | Zod contracts including intake/extraction/preparation, shared limits, strict UTF-8 decoding, SHA-256, indexed source ranges/physical lines, occurrence identity, ledger provenance validation and token-count adapters |
| `packages/classifiers` | Pure deterministic artifact-family and request-only intent rules; no source rewriting or action authorization |
| `packages/evidence` | Pure deterministic protected-occurrence extraction, bounded ledger construction, independent intent priorities and explicit uncertainty; no reduction or execution |
| `packages/reducer` | Pure deterministic reduction/rendering, independent canonical occurrence and whole-pipeline validation, readiness, and reusable async preparation/retrieval over the store interface |
| `packages/retrieval` | Private exact-byte content-addressed storage, atomic publication, bounded verified reads, path safety and durable case records |
| `apps/cli` | Ordered file/stdin/paste reading, shared intake/extraction/preparation/retrieval orchestration, errors/limits and explicit payload versus local diagnostics; compatible single-file command |
| `tests` | Independent occurrence/byte reconstruction oracles, tampering, path safety, dense/adversarial bounds, full-payload measurements, and actual executable/stdin/restart/golden tests |
| `fixtures/foundation` | Synthetic input and deterministic expected artifact output |
| `fixtures/intake` | Synthetic examples for every advertised family, mixed/unknown input, and expected multi-source intake output |
| `fixtures/evidence` | Independently authored synthetic protected-occurrence oracles for all categories and eight artifact families |
| `fixtures/reduction` | Compact synthetic repetition/success/Unicode recipes with independently enforced reduction thresholds |
| `.github/workflows/ci.yml` | Clean install, build, typecheck, tests, and artifact/intake/extraction/preparation CLI smoke commands on Windows/Linux |

Future boundaries are intentionally **not empty scaffold directories**:
`packages/eval` (paired quality evaluation),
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
| `EvidenceLedger` | Full intake snapshot, bounded exact-source occurrences, unique IDs, canonical ordering, independently verifiable byte/character ranges, complete ranking references and explicit extraction warnings |
| `TransformationRecord` | Discriminated operation, affected source ranges, comparable before/after counts and delta, opaque retrieval handle, reason |
| `ContextPackage` | Prepared-text/manifest/index/ledger/warning/readiness shape; duplicate/dangling identity checks |
| `PreparationRoot` / `PreparedContext` | Versioned original intake/policy/tokenizer root and bounded local package/mapping/occurrence-coverage/count shapes; full clearance additionally requires the independent async validator |
| `ContextReceipt` | Human-readable preserved/reduced/omitted/contradictory/missing items, counts, warnings, and explicit readiness |
| `EvaluationResult` | Same-model/question/settings paired run shape; repeat counts, rubric, latency, declared counting method, measured/unavailable usage, completed/recorded/unavailable outcomes |

**A successful schema parse is NOT pipeline integrity clearance, readiness
assessment, user approval, durable retrieval, or an evaluation result.** It checks
shape and local consistency. The preparation pipeline now checks independently
anchored occurrence coverage, stored bytes and transformation provenance; immutable
approval and actual model measurements remain later stages. `ready` in a standalone
schema is just a declared variant, not handoff authorization. Prefer `unvalidated`
for manually constructed foundation packages. Synthetic contract tests do not
constitute model evaluations.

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
  artifact identity, source bounds, exact content, and hash.
  `createSourceIndex(text)` offers a frozen `SourceIndex` with the same `rangeFor`
  and `slice` semantics using a private UTF-8 prefix table; extraction and ledger
  validation use one index per source rather than re-encoding each prefix.
  A span schema alone cannot establish its position in an artifact it has not
  received.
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
- **Retrieval:** fixed-length opaque `blob:sha256:<digest>` handles can associate
  equal bytes with multiple original occurrences. The implemented store verifies
  bytes; the preparation/retrieval pipeline additionally verifies the independently
  expected case and complete occurrence/provenance coverage. Handles are not paths.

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
repeatable MVP demonstration (#8). Foundation, ingestion/classification, and
protected extraction/provenance and reversible reduction/validation are
implemented here. Receipt/approval and later steps are still separate work.

#9 and #10 are deferred roadmap trackers requiring successful MVP completion
**and explicit reprioritization/new scope**. There are no remote connectors,
dashboard, IDE extension, multimodal processing, or multi-tenant product features
in this implementation. Deterministic evidence protection always outranks a
compression target or model choice.

## License

Apache License 2.0. The original `LICENSE` is unchanged.
