# Developer Workflow Evidence Sufficiency Scoring v2

Status: shadow mode. Version: `developer-workflow-evidence-sufficiency-v2.0.0`.

## Meaning and non-goals

The score measures how complete, relevant, current, attributable, causally useful, validated, and safe the available evidence is for one declared developer task.

It is not:

- a probability that an answer is correct;
- model confidence or model quality;
- approval to send data or perform an action;
- a replacement for integrity, security, authorization, or review gates;
- comparable across profiles without the profile and rubric versions.

The existing `evidence-sufficiency-v1` score and `evidence-gate-v1` remain the
enforcement authority during shadow mode. V2 runs only after reduction and
integrity validation. It returns either a scored prepared package or an explicit
unavailable result. It never scores the raw user prompt.

## Profiles and prior weights

Weights are expert priors, not empirically optimal claims. Values are percentages; the implementation stores basis points summing to exactly 10,000.

| Profile | I | D | P | R | C | E | V | N | T | H |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| test-failure | 10 | 18 | 10 | 18 | 14 | 10 | 10 | 5 | 5 | 0 |
| runtime-exception | 8 | 22 | 12 | 15 | 14 | 14 | 5 | 4 | 6 | 0 |
| build-ci-failure | 8 | 20 | 14 | 14 | 12 | 14 | 10 | 3 | 5 | 0 |
| operational-incident | 8 | 18 | 10 | 8 | 10 | 20 | 8 | 5 | 8 | 5 |
| source-diff-review | 14 | 18 | 14 | 2 | 18 | 2 | 14 | 4 | 12 | 2 |
| implementation-request | 20 | 8 | 10 | 4 | 18 | 6 | 16 | 5 | 10 | 3 |
| explanation | 16 | 22 | 16 | 2 | 12 | 4 | 4 | 10 | 12 | 2 |
| continue-work-handoff | 12 | 8 | 14 | 8 | 10 | 6 | 12 | 5 | 7 | 18 |

Applicability is declared by the profile before evidence is scored:

- `required`: the first checklist level is mandatory; missing it gives the criterion zero and state `missing-required`.
- `optional`: missing evidence can leave the criterion at zero without pretending a required fact is absent.
- `not-applicable`: allowed only for a zero-weight criterion.

## Criteria

| ID | Criterion | Scope |
|---|---|---|
| I | Intent / answerability | Task, target, audience, constraints, and success condition |
| D | Direct primary evidence | Observed failure/output/diff/source rather than paraphrase |
| P | Provenance / identity / freshness | Artifact identity, revision/run binding, lineage, integrity |
| R | Reproduction / controlled contrast | Triggering command/input and relevant before/after or fail/pass contrast |
| C | Structural / semantic closure | Exact files, frames, interfaces, dependencies, causal links |
| E | Environment / chronology | Runtime/toolchain/configuration, timestamps, ordering |
| V | Validation | Executed checks bound to the same target and negative/regression coverage |
| N | Relevance / precision / organization | Focus, deduplication, organization, truncation control |
| T | Trust / consistency / safety / privacy | Contradictions, secret handling, untrusted content, permissions |
| H | Continuity / decision state | Repository/ref, completed/remaining work, decisions, blockers, owner |

Each criterion uses a versioned, profile-specific checklist. Its only numeric values are `0`, `250`, `500`, `750`, and `1000` permille. Levels are cumulative strict supersets. Repeated evidence occurrences do not increase distinct checklist coverage.

## Evidence states and unknowns

The allowed states are:

- `present`;
- `missing-required`;
- `unknown`;
- `not-applicable`;
- `contradicted`.

Unknowns are never renormalized away. The lower bound scores unknown criteria at zero; the upper bound scores them at their maximum supported level. `assessedWeightBps` reports how much profile weight was actually assessed. The displayed percentage is the conservative capped lower bound.

## Integer arithmetic

1. Criterion values use integer permille.
2. Profile weights use integer basis points and sum to 10,000.
3. Weighted permille is `roundHalfUp(sum(weightBps × criterionPermille) / 10000)`.
4. Displayed percent is `roundHalfUp(lowerPermille / 10)`.
5. Known weights are never renormalized when other criteria are unknown.
6. Caps apply to both lower and upper bounds after the uncapped composite is computed.

## Grouped subscores

- `task-definition`: I, N, H
- `evidence-closure`: D, R, C, E
- `assurance`: P, V, T

Each group reports its profile weight, assessed weight, lower bound, and upper bound. Group values are normalized only within their fixed group weight; the overall score is never reweighted.

## Hard gates

Hard gates are evaluated independently of score:

| Gate | Effect |
|---|---|
| Wrong subject, revision, run, or artifact | block |
| Unverifiable decisive provenance | block |
| Required evidence lost or no longer retrievable | block |
| Secret or sensitive evidence | quarantine |
| Untrusted content used as policy/tool authority | block |
| Material unresolved contradiction | cap at 39 |
| Decisive unresolved contradiction | block |
| Failed integrity | block |
| Protected evidence mutation | block |
| Passed validation stale or bound to another target | block |

The report preserves the diagnostic composite and also emits `effectivePercent` and `effectiveVerdict`. Blocked or quarantined reports have no effective percentage and cannot be presented as actionable.

## Caps

| Condition | Maximum |
|---|---:|
| No objective or decisive observed artifact | 29 |
| Missing expected target identity | 49 |
| No related reproduction and no validated immutable occurrence | 49 |
| Material truncation | 59 |
| Review or implementation lacks current validation | 69 |
| Permission/data expansion lacks analysis and negative tests | 49 |
| Handoff lacks repo/ref/validation/completed-vs-remaining state | 49 |
| Material unresolved decisive contradiction | 39 |

## Verdicts

| Score | Verdict |
|---:|---|
| 0–29 | insufficient |
| 30–49 | triage-only |
| 50–69 | conditional |
| 70–84 | actionable |
| 85–100 | strong |

Autonomous durable action additionally requires:

- score at least 80;
- no block or quarantine;
- P at least 750;
- T at least 750;
- current validation bound to the target identity;
- explicit authorization.

## Trusted feature boundary

Providers consume a strict `TrustedFeatureSnapshot`, produced by
`createPipelineFeatureSnapshot` or `createTrustedFeatureSnapshot`, plus a
`PreparedReductionEvidence` contract. The scorer does not classify or reduce
content. The upstream boundary supplies:

- declared task facts;
- target identity and target hash;
- validation attestations bound to that target hash;
- source trust classes and scanner findings;
- continuity/decision state;
- integrity, readiness, authorization, and lineage;
- normalized feature facts with authority labels.
- reduced payload digest and byte length;
- visible and retrievable evidence identities;
- token-change metadata;
- transformation, mapping, restoration, and warning counts and hashes.

Those structures are sealed together with the source and evidence manifests in
one `prepared-scoring-envelope-v2` digest. The only public scoring entry point
accepts that envelope. The low-level arithmetic scorer is package-private, and a
standalone report declares itself non-authoritative without the sealed envelope.

Declared task text can establish only I. Pipeline-observed facts cannot self-attest P, V, or T. Validated attestations require evidence IDs. Source or log prose cannot claim that tests passed, grant authorization, establish provenance, or suppress a security gate.

Every supplied source has exactly one trust classification. Fact and finding
citations must resolve to evidence authorized by the envelope; direct-content
facts must cite visible evidence. Retrievable-only evidence supports audit and
recovery, not direct-content sufficiency credit.

If reduction is unvalidated, or profile classification is missing/ambiguous,
the public provider returns an explicit unavailable result. It does not choose
a profile by scanning the reduced prompt.

## Provenance and lineage

Every cited evidence ID has artifact ID/name, artifact hash, content hash, exact UTF-16/UTF-8 range, optional revision/run/time, and relationship. Provider input rejects duplicate source IDs, duplicate evidence IDs, missing sources, and evidence whose bytes do not match its declared source range.

Path comparison is case-sensitive by default. Case-insensitive comparison is
allowed only when the upstream target explicitly declares an insensitive
repository/filesystem boundary.

The prepared report binds its target, trusted feature snapshot, reduced payload,
visible-versus-retrievable evidence coverage, token change, transformation
manifest, mappings, restorations, normalized warnings, source hashes, and exact
evidence identity. Only evidence visible in the reduced package contributes
direct-content credit; retrievable evidence remains represented for audit.

Reduction diagnostics are not a second sufficiency score. Token reduction,
retention, retrievability, and transformation counts remain independently
inspectable.

Criterion N uses those reduction records together: retained useful evidence,
deduplication, bounded retrieval overhead, and evidence that distinct failures
were not merged. Token reduction by itself earns no sufficiency credit.

## Optional semantic assessor

The optional assessor receives only frozen JSON containing requested checklist items and allowed evidence IDs. It receives no tools or files and cannot emit gates or caps. Its cache key binds model, prompt, input, configuration, allowed evidence IDs, and requested items. Cache hits are revalidated against the current scope. Invalid output, mutation attempts, exceptions, or unavailable execution produce `unknown`, never synthetic success.

## Versioning

Outputs carry:

- scoring method and schema version;
- profile version and hash;
- rubric version and hash;
- scoring-spec version and hash;
- source lineage and snapshot hashes;
- complete provenance for every cited or gating evidence ID.

Any scoring-semantic change requires a version/hash change. V1 remains unchanged during shadow collection.
