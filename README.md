# Context Overflow

**When everything fits, nothing stands out.**

Context Overflow is a Microsoft Global Hackathon 2026 project for preparing
smaller, evidence-preserving troubleshooting context **before** a coding agent
reasons over it. Diagnostic quality, exact provenance, and reversible omissions
take priority over token savings.

## Current status: foundation only

This repository currently provides a strict TypeScript workspace, runtime
contracts, exact-source/range/hash utilities, a replaceable token-counting
interface, and a CLI that emits **one unclassified artifact**, not a prepared
context package. It makes no model or network calls.

Extraction, classification, reduction, durable retrieval, receipt generation,
approval, UI, MCP/plugin integration, evaluation, and coding-agent handoff are
**not implemented**. Their contracts describe data shapes, not working features.
The CLI deliberately rejects stdin and multiple files until ingestion is added.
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

`build` compiles the core before the CLI with TypeScript project references.
`typecheck` checks both packages and the TypeScript tests; `test` builds and runs
Node's built-in test runner. Test files use Node 24's native TypeScript stripping;
production entry points run built JavaScript. Dependency installation does not
download or run a project setup script.

## Run the foundation CLI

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

The CLI accepts one nonempty, regular UTF-8 file, up to and including **1 MiB**.
It requires an explicit source ID rather than deriving identity from content.
Output is JSON validated by `ArtifactOutputSchema`, with `schemaVersion: 1`, an
`artifact`, and a `tokenCount`. The artifact is always `type: "unknown"`; an unknown
source timestamp is explicitly `null` rather than a fabricated current time.
The filename is a display name, not identity or an absolute-path locator.
`metadata.origin` records `local-file`.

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
synthetic fixture is intended for sharing. Do not paste sensitive artifact output
into a model conversation: this foundation is not a redactor, and a future plugin
cannot retroactively remove raw data already in a conversation.

## Workspace boundaries

| Path | Implemented responsibility |
| --- | --- |
| `packages/core` | Zod contracts, strict UTF-8 decoding, SHA-256, source ranges, occurrence identity, and token-count adapters; no UI or filesystem ingestion |
| `apps/cli` | Local single-file reading, errors/limits, and schema-validated JSON output through the shared core |
| `tests` | Contract, hash/range/provenance, tokenizer, and actual executable/golden tests |
| `fixtures/foundation` | Synthetic input and deterministic expected artifact output |
| `.github/workflows/ci.yml` | Clean install, build, typecheck, tests, and CLI smoke invocation on Windows/Linux |

Future boundaries are intentionally **not empty scaffold directories**:
`packages/classifiers` (intent/artifact detection), `packages/evidence`
(extractors/ledger), `packages/reducer` (safe transformations), `packages/retrieval`
(durable local omissions), `packages/eval` (paired quality evaluation),
`apps/preview` (receipt/approval UI), and `plugin` (self-contained Copilot/Agency
integration). Introduce them only when their sequential issue is implemented.

## Contract and source semantics

All schemas and inferred TypeScript types are exported by
`@context-overflow/core`. Required fields have no silent defaults; contract objects
reject unknown fields. Explicit metadata/settings bags allow JSON values.
Use `.parse(unknown)` to throw a `ContractError`, or `.safeParse(unknown)` to inspect
validation issues. Errors identify the failed field without printing source text.

| Contract | Foundation guarantees |
| --- | --- |
| `Artifact` | Source ID, declared type/name, exact text, UTF-8 encoding, nullable source timestamp, JSON metadata, verified byte length/content hash |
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
repeatable MVP demonstration (#8). Only the foundation is implemented here.

#9 and #10 are deferred roadmap trackers requiring successful MVP completion
**and explicit reprioritization/new scope**. There are no remote connectors,
dashboard, IDE extension, multimodal processing, or multi-tenant product features
in this implementation. Deterministic evidence protection always outranks a
compression target or model choice.

## License

Apache License 2.0. The original `LICENSE` is unchanged.
