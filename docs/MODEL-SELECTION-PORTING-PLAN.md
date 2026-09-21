# Model-selection port: milestone implementation and validation plan

**Status:** Deterministic selection, joined-host adapter, and both canvas decision controls implemented locally; full port and live-host validation remain incomplete.
**Prepared:** 2026-09-17.
**Source:** Attached `token-compression-for-longer-prompts` repository.
**Target:** This Context Overflow Copilot plugin repository.
**Architecture:** Hexagonal architecture; deterministic domain, application use cases,
explicit ports, replaceable host/storage/UI adapters.

Implementation evidence: [M0 baseline and feasibility](validation/MODEL-SELECTION-M0.md)
and [M1 downstream foundation](validation/MODEL-SELECTION-M1.md). Automated M1 checks
pass; source/live-host gates remain incomplete. The joined extension now enables
ephemeral model review in both canvases. See [deterministic/canvas validation](validation/MODEL-SELECTION-M2-M5.md).

**Approved scope amendment:** The latest user request explicitly adds **Accept
model suggestion**, **Reject suggestion**, and **all host-available models**.
This supersedes the original advisory-only/no-apply restrictions in the milestone
outline below. Acceptance may request a checked host switch; no automatic switch,
inference, prompt approval, or prompt send is authorized by model review. M1's
historical default-disabled results remain unchanged.

## 1. Outcome and interpretation

Port the complete **model-selection/advice process**, not the wrapper's ownership
of a Copilot conversation. The plugin must:

1. Finish its existing context preparation and produce the recommended prompt.
  **All seven existing CQ signals (CQ-01–CQ-07) must finish before model selection
  starts.** Keep their count, order, decisions and existing pipeline unchanged;
  selection is a separate downstream stage, not an eighth CQ signal.
2. Use **that exact recommended prompt** as the model-selection input, rather than
   independently classifying the original paste or a rendered receipt.
3. Discover the customer's **currently selected model from the same joined
   Copilot host session only**. Do not infer it from the prompt, model names,
   environment defaults, another conversation, or the evaluation worker.
4. Recommend only models confirmed available to that customer by the host and
   eligible under a validated, versioned capability policy.
5. Show current model, model recommendation, reasons, and suggested-prompt token
   estimates together in the final plugin review/output screen.
6. Recompute or visibly invalidate advice after edits, rescoring, evidence changes,
   model changes, or catalog/policy changes.
7. Preserve exact-text handoff, evidence gates, cancellation, and explicit approval.

**Interpretation of “suggested tokens”:** show the estimated input-token count of
the suggested prompt, original-versus-suggested savings, and known context capacity.
Also show the suggested **model**. The source does not calculate an ideal generated
answer length. Do not invent a recommended output-token limit or claim measured
usage/cost savings. An output limit, if present in trusted metadata, is a separate
capacity field, not a recommended answer size.

**Selection never switches automatically.** Explicit acceptance requests a switch
to the stored recommendation after prompt, review, session, model, and catalog
checks. Rejection leaves the model unchanged. Neither approves nor sends a prompt.
No replacement customer session is created and no advice is appended to the prompt.

## 2. Verified baseline and important differences

### Target integration anchors

| Existing component | Verified behavior and port implication |
| --- | --- |
| [Current model-fit facts](../packages/core/src/model-fit.ts#L3-L25) | Three basic classifications; `eligibleModelIds` is constrained to an empty array and `automaticRouting` is false. This is not a selection engine. Preserve the v1 contract; add a separate versioned advice contract. |
| [Joined host extension](../apps/plugin/copilot-extension/context-overflow/extension.mjs#L198-L235) | Intercepts submitted prompts using `joinSession`; this is the customer-session boundary for host model discovery. |
| [Paste summary contract](../apps/plugin/src/paste-workflow.ts#L69-L110) | Carries `suggestedPrompt`, original/prepared/saved token counts, tokenizer and method. Extend its versioned projection, not the prompt text. |
| [Prompt projection and summary](../apps/plugin/src/paste-workflow.ts#L213-L376) | `suggestedPromptForData`, `projectionFactoryFor`, and summary generation establish the exact automatic-conversation payload. Select after this projection exists. |
| [Pipeline application boundary](../packages/review/src/context-pipeline.ts#L49-L97) | Existing dependency ports and `ContextPipelineProjectionContext` support downstream composition. Model advice must not alter optimization, protection, verification, or the score. |
| [Configured receipt/facts contracts](../apps/plugin/src/contracts.ts#L89-L126) | Strict schemas require deliberate compatibility changes; adding fields only to a UI is insufficient. |
| [Configured review UI](../apps/preview/src/ui/App.tsx#L84-L126) | A second customer-visible review surface must receive the same advice projection. Preserve its current uncertainty disclosures. |
| [Isolated worker model verification](../apps/plugin/src/copilot-worker.ts#L258-L315) | Creates and verifies its own configured session. Its `getCurrent()` response is **not evidence of the customer's active model**. Leave this isolation contract intact. |
| [Packaged extension E2E harness](../tests/pipeline-plugin-e2e.test.ts#L123-L245) | Loads an external copy of the bundle with a fake extension SDK and captures sends. Extend it for host metadata; mocks alone do not prove real SDK support. |
| [Signal-porting guidance](NEW-SIGNAL-PORTING.md#L21-L61) | Existing CQ signal matrix is a strict seven-entry contract. Keep model advice separate rather than inserting MF IDs into CQ v1. |

### Source inventory to port

The following implementations and contracts were inspected in the attached source.
Freeze their exact source revision and fixture inventory in M0 before copying code.

| Source implementation/symbol | Disposition |
| --- | --- |
| `instructionText`, routine task classes | Port instruction-versus-evidence handling and risk veto behavior, not just simplified regex matches. |
| `classifyMf01`, `createMf01ExactOperationDetector` | Exact-operation classification; curated `tool-suitable` candidates. |
| `classifyMf02`, `createMf02BoundedRoutineTaskDetector` | Bounded routine tasks; supplied evidence, curated task classes, unresolved-dependency and security/concurrency vetoes; `fast` candidates. |
| `classifyMf03`, `createMf03ReasoningIntensiveTaskDetector` | Reasoning-intensive classification and source confidence/threshold behavior; `deeper-reasoning` candidates. |
| `classifyMf04`, `createMf04ContextVolumePressureDetector` | Context-volume pressure; included in the inspected composition, despite older M5 documentation describing only three cases. Port as part of full coverage. |
| `createCuratedModelCapabilityPolicy`, `selectEligibleModelsForCategory` | Validation, reliable metadata, capability/tool/access/capacity eligibility, ranked candidate ordering and exclusion reasons. |
| Default curated policy and JSON policy loader | Port versioned policy semantics and authorized local override support. Review entries before shipping: curation is editorial policy, not vendor-certified capacity/performance data. |
| `ModelCatalogPort`, `CopilotSdkModelCatalog`, `FakeModelCatalog` | Preserve availability contract and test doubles; replace wrapper-owned runtime access with a supported customer-host adapter. |
| `mergeModelAdvice` | Blocked/disabled handling, missing-evidence precedence, highest-priority tier, conflicts resolving to keep-current, and explanatory reasons. Adapt existing CQ gate results rather than importing another CQ pipeline. |
| `buildSemanticAdviceGate`, `PreflightService.prepare`, response validation | Source has an implemented opt-in semantic path, not merely a future proposal. Port the model-fit ambiguity/capability slice with bounds and abstention; do not re-port context reduction. |
| `estimateTokens` | Source heuristic uses `ceil(text.length / 4)` (UTF-16 units); target fallback uses UTF-8 bytes. Handle this intentional numerical difference explicitly. |

**Source capacity semantics:** MF-04 triggers when estimated prompt tokens are
**at least 70%** of the curated current-model context window. A replacement must
meet a minimum of `ceil(estimatedTokens * 1.3)` and the `large-context` category.
Its recommendation priority is 10; MF-01/02/03 default to 0. Missing evidence still
takes precedence. Missing capacity is unknown, not proof of safety.

**Not imported:** wrapper TUI, command loop, credentials, customer-session creation,
wrapper submission ownership, duplicate evidence stores, automatic switching, or
whole CQ implementations already owned by this repository.

### Research limitations and working-tree protection

- Recorded source HEAD: `da178fe075dc5a7d3454781d88038a4bc45c1398`.
- Recorded target HEAD: `3066916a3f758268ee98ce53129579ed5519a1d3`.
- The source working tree was reported clean. The target extension entrypoint had
  an existing local modification; preserve it and re-inspect the diff before work.
- Follow-up local SDK inspection verified that `joinSession()` returns
  `CopilotSession`; its experimental session RPC exposes `model.getCurrent()` and
  `model.list()` using that session's auth/integration context. The current ID is
  optional and the roster contains loosely typed JSON entries, so adapter validation
  and real-host testing remain required. The installed SDK also declares
  `model.switchTo`; the latest user request authorizes its explicit accept-only use.
- Implementation validation is recorded separately; historical source validation
  is not a new validation result. No live-host/inference validation is claimed.

## 3. Hexagonal architecture

```mermaid
flowchart TD
    Host[Joined customer Copilot session] --> HA[Host metadata adapter]
    HA --> HP[CustomerModelContextPort]
    CP[Existing context preparation and exact prompt projection] --> UC[AssessModelSelection use case]
    HP --> UC
    Policy[Validated local capability policy adapter] --> PP[CapabilityPolicyPort]
    PP --> UC
    Token[Existing target tokenizer adapter] --> TP[PromptTokenCounterPort]
    TP --> UC
    UC --> Domain[Pure MF classifiers, eligibility and advice merge]
    UC --> SP[Optional SemanticAdviserPort]
    SP --> SA[Bounded approved adviser adapter]
    UC --> Result[Versioned prompt-bound model advice]
    Result --> Store[Session-bound advice store adapter]
    Result --> Paste[Paste canvas presenter]
    Result --> Review[Configured review presenter]
    Result --> MCP[MCP receipt and facts presenter]
    Paste --> Decision[Existing explicit user decision]
    Review --> Decision
    Decision --> Send[Existing exact-text handoff]
```

### Ownership and dependencies

Introduce one focused package, **`@context-overflow/model-selection`**, with
`domain`, `application`, and `ports` boundaries. Keep concrete adapters in the
plugin composition/infrastructure layer; keep UI rendering in the existing
canvas/preview adapters.

- **Domain:** MF-01–04, instruction extraction, task classes, capability-policy
  validation, eligibility, conflict/precedence rules, immutable result schemas.
  No filesystem, environment, clock, SDK, HTTP, React, or session access.
- **Application:** `AssessModelSelection` accepts an exact prompt snapshot and
  existing evidence-gate result; obtains trusted metadata through injected ports;
  produces bounded advice. `RefreshModelSelection` handles draft/model changes.
- **Ports:** `CustomerModelContextPort`, `CapabilityPolicyPort`,
  `PromptTokenCounterPort`, optional `SemanticAdviserPort`, `ModelAdviceStorePort`,
  and injectable clock/cancellation dependencies where needed.
- **Driving adapters:** automatic-paste workflow, configured review/handoff, and
  offline fixture/evaluation driver. A normal non-intercepted prompt still passes
  through unchanged; this port does not lower interception thresholds.
- **Driven adapters:** supported joined-host metadata access, local policy loading,
  current tokenizer, session-scoped persistence, fake host, optional isolated adviser.
- **Composition root:** plugin runtime wires adapters into the use case. Review
  projection receives validated advice, never a raw SDK session.
- **Dependency direction:** apps depend on the new package and review; the new
  package may use stable core primitives, but core must not depend back on it.
  Review may consume its result contract without importing plugin infrastructure.
  No source-repository imports or runtime dependency on the attached checkout.
- Add the package to workspace/build references and bundle exports deliberately.
  Do not upgrade the Copilot SDK merely to bypass an unverified host capability.

### Required contracts

| Contract | Minimum information and invariants |
| --- | --- |
| `PromptSelectionSnapshot` | Exact text; `promptDigest`; byte length; `origin` = suggested/edited/original/configured-handoff; review generation/revision; projection digest. Constructed server-side from the selected payload, never from displayed HTML. |
| `CustomerModelContext` | Session binding; observed current model ID or explicit unknown state; observation time/version; host provenance; available catalog or explicit unavailable status; catalog fingerprint. Current model and roster failures are independent. |
| `CapabilityPolicySnapshot` | Policy version and digest; validated capabilities, ranks, restrictions and metadata provenance. Custom policy replaces or merges only under a documented rule; source override semantics are the default to preserve. |
| `PromptTokenMetrics` | Original and exact selected-prompt counts; signed delta; savings; method/tokenizer ID; optional known capacity and prompt-only pressure. Never mix two tokenization methods in one savings calculation. |
| `ModelSelectionResult` | Schema/engine version; result ID; all input fingerprints; current model provenance; action; recommendation or null; eligible candidates and exclusion reasons; MF facts; bounded reasons; token metrics; adviser status; `automaticRouting: false`. |
| `ModelSelectionStatus` | Distinguish pending, ready, stale, disabled, host-unavailable, policy-invalid and error. Do not translate “unknown current model” into “current model is suitable.” |

Advice actions preserve `keep-current`, `recommend-model`, and `gather-evidence`.
Availability/status is separate from action, so “advice unavailable; host unchanged”
does not assert knowledge of an unknown model ID.

Use a **separate advice record/digest** bound to the existing prompt projection and
review binding. Host metadata refresh must not change canonical evidence hashes,
the source receipt, or prompt bytes. Old strict persisted records remain readable
through explicit optional projections/versioned readers; do not silently loosen
the empty-candidate invariant in `ModelFitFactsSchema` v1.

## 4. Runtime behavior and customer model discovery

### Required order

1. Capture/expand only the evidence already authorized by the existing workflow.
2. Run current intake, classification, analysis, optimization, protection,
   verification and scoring without changing their semantics.
3. Materialize the final suggested-prompt projection and bind its exact bytes.
4. Read the current model from the joined customer session; obtain its available
   roster using a documented host capability proved in M0/M3.
5. Count the selected prompt with the target tokenizer, load the validated policy,
   run MF checks and merge with the existing evidence-gate outcome.
6. Optionally resolve permitted model-fit ambiguity through the bounded adviser.
7. Publish advice only if prompt/review/session/model/catalog/policy fingerprints
   still match. Render it outside the editable prompt.
8. At continue/handoff, preserve current approval semantics and exact-text send.
  Never switch as a side effect of continue/handoff. Only the separate explicit
  model-accept operation may request a checked host change.

### Supported API proof, not an assumed API

M0 must establish whether the joined extension supports a current-model read
(candidate: `rpc.model.getCurrent()`) and a roster query. Do not implement a guessed
`listAvailable()` method. A separate wrapper `CopilotClient.listModels()` is not
automatically an acceptable replacement for a joined-host service.

- Prefer a documented joined-session/client host service whose account and session
  association can be verified.
- If extension and MCP processes are separate, use a narrowly scoped validated
  host-context bridge bound to the session and review. Protect it as trusted
  infrastructure; never accept a customer model ID supplied as an ordinary tool
  argument or inferred from a prompt.
- Cache by session and host/account association, never globally across customers.
  Use bounded metadata deadlines and refresh on model changes and before handoff.
- If current model is unavailable, show **Current model unavailable** and suppress
  concrete model comparison/recommendation. Prompt token estimates still work.
- If current model is known but roster is unavailable, show the current model and
  **Recommendations unavailable**. Curated policy is not an entitlement list.
- An offline test may inject model metadata, but label it **simulated**, never
  **customer current model**.
- Do not scrape the model selector UI, read unrelated host settings, inspect
  credentials, launch a customer session, or infer capabilities from model names.
- If no supported API exists, record a release blocker for full host-aware advice.
  A gracefully degraded build is useful but must not be called a complete port.

### Edits, alternate payloads, and races

| Event | Required behavior |
| --- | --- |
| Suggested prompt first appears | Analyze the exact `summary.suggestedPrompt`; use the exact configured handoff payload on the configured path. |
| Editor changes | Mark prior advice stale immediately. Recount/reassess the exact draft through a bounded server operation; debounce/cancel obsolete requests. No implicit inference call per keystroke. |
| Rescore/add evidence/restore | Existing new review generation invalidates prior approval as today; generate a fresh prompt-bound advice record after preparation. |
| Continue with edited prompt without rescore | Keep the existing user action. Assess/count the exact editor text without claiming the old evidence score validates the edit; do not silently substitute the suggested prompt. |
| Continue with original | Analyze/count original text as a distinct original-origin snapshot; do not display reduced-prompt advice as if it applies to the original. |
| Host model changes while reviewing | Refresh and republish; refuse stale acceptance. Only explicit acceptance may issue a checked model-set request. |
| Old async result arrives last | Reject by revision/generation and input fingerprints. A result for A must not overwrite B. |
| Catalog/model/policy refresh fails | Remove stale recommendation; retain visible unavailable reason and unchanged host behavior. Evidence and approval gates stay authoritative. |
| Closing/cancelling review | Abort pending work, release session-bound resources, and send nothing. |

There is no assumed atomic “read model and send” host API. Record the model as
**observed at time of check**, recheck immediately before handoff where supported,
and do not claim the plugin locks the model or guarantees provider-effective usage.
Metadata-only changes invalidate advice, not canonical evidence approval; text or
evidence changes follow existing approval invalidation rules.

## 5. Final output screen contract

Add a **Model fit for this prompt** card beside the existing prompt/token output in
both the automatic paste canvas and configured review UI. Project the same bounded
result through receipt/facts APIs where host context exists.

Display:

- **Current model:** host-reported display name/ID, or explicit unavailable state.
- **Suggested model:** eligible name/ID, “Keep current model,” “Gather evidence
  first,” or “Recommendation unavailable.”
- **Why:** MF IDs with short explanatory reasons and any policy/availability limit.
- **Prompt tokens (estimated):** original → exact suggested/edited prompt.
- **Reduction:** tokens and percentage saved; if the edit increases size, display
  the increase rather than a negative “saving”; guard zero-length arithmetic.
- **Context capacity:** only when known; label host-reported versus curated. Any
  utilization ratio is **prompt-only**, excluding hidden conversation/system/tool
  context and reserved output. Do not label it total remaining session capacity.
- **Freshness:** pending/stale/ready state for the currently shown prompt and model.
- **All available models:** every entry returned by the joined host, including
  uncurated/provider-qualified entries and disabled entries clearly labelled.
- **Disclosure:** model decisions are separate from prompt approval/send; report
  pending, rejected, host-confirmed acceptance, or unconfirmed outcome truthfully.

Preserve existing continue-original, rescore-edited and continue-edited controls.
Add separate **Accept model suggestion**, **Reject suggestion**, and refresh
controls. Only the stored advice ID and bound context travel in the decision
request; the browser cannot select an arbitrary model ID. Deferred/confirmation
responses are unconfirmed, never silently approved or automatically retried.

Escape model labels and reasons in both renderers. Bound IDs, reasons, candidates,
and result sizes; never inject prompt text, local paths, or account data into advice
telemetry. Accessibility includes keyboard navigation, screen-reader status and
non-color-only stale/unavailable indications.

The final output here means the plugin's review/output surface, **not an alteration
of the downstream assistant answer**. Preserve existing idle-close behavior unless
a separate UX decision explicitly changes that lifecycle.

## 6. Milestone execution plan

**Sequencing:** M0 → M1 → M2 → M3 → M4 → M5 → M6 → M7 → M8.
Each milestone is a separately reviewable change with its own validation record.
The next milestone cannot be marked complete until the preceding gate is green.
Host capability blockers may permit independent development using fakes, but do
not count as a passed live gate or full feature completion.

### M0 — Freeze scope, source parity, and host feasibility

**Deliverables**

- Record source/target revisions and local diffs; preserve existing extension edits.
- Confirm permission/license/notice requirements before copying source or fixtures.
- Inventory all MF-01–04, catalog, policy, instruction/routine helpers, semantic
  capability logic and associated source unit/integration/live fixtures.
- Record intended departures: target token estimator, existing gate ownership,
  host discovery, no customer-session creation, advisory-only UX.
- Install declared dependencies in a controlled development environment; inspect
  pinned SDK declarations and document actual joined-host capabilities per host.
- Establish source and target build/test baselines and separate automated/live runs.

**Validation:** reproducible revision inventory, source license disposition, API
capability evidence, source and target baseline results, agreed unavailable states.

**E2E after M0:** run the existing externally copied plugin bundle journey:
paste → review → exact edited/original send; configured prepare → approve → handoff;
cancel → no send. Perform a CLI/Desktop smoke baseline on claimed supported hosts.

**Exit gate:** baseline results recorded; supported host discovery route proved or
explicitly blocked. No runtime-model assumptions left undocumented.

### M1 — Introduce the hexagon and versioned contracts

**Deliverables**

- Add the model-selection package, port interfaces, result schemas and fake adapters.
- Add workspace/TypeScript/bundle wiring and import-boundary checks.
- Define prompt/session/review/advice bindings and explicit unknown/stale states.
- Preserve legacy model facts, CQ matrix, stored receipt readers and handoff payloads.
- Add a default-disabled model-advice composition switch, with a null implementation.

**Validation:** strict schema tests; old/new serialization; cyclic/forbidden import
tests; default-disabled behavior; result bounds; malformed host context rejection.

**E2E after M1:** execute the packaged baseline flow with the feature disabled and
with fake host metadata unavailable. Existing UI and sends remain unchanged;
legacy stored reviews reopen successfully.

**Exit gate:** build/typecheck/tests green; no new side effects, model requests or
payload changes; package runs without the source checkout.

### M2 — Port deterministic model selection and catalog policy

**Deliverables**

- Port MF-01–04 and shared instruction/routine helpers with source fixture parity.
- Port policy validation, capability/access/tool/capacity filtering, ranks and
  deterministic tie handling. Retain candidate rejection reasons.
- Port merge semantics: blocked/disabled → keep-current; evidence requests win;
  MF-04 priority 10; equal-tier conflicting model IDs → keep-current.
- Validate the shipped curated policy and local override behavior; unknown entries
  remain ineligible for inferred advice rather than guessed from names.
- Adapt token counting through the target port. Preserve source-threshold fixtures
  using a source-compatible test counter, then separately test the production
  UTF-8 estimator and document non-ASCII result differences.

**Validation:** all migrated positive/negative/ambiguous cases; risk vetoes;
fenced-code contamination; no/current-only candidates; unreliable metadata;
duplicates; capacity threshold exactly at 70%; replacement minimum boundaries;
MF-02/MF-03 conflict; MF-04 precedence; missing-evidence precedence; no-price claims.

**E2E after M2:** drive the built selection use case from the packaged fixture
adapter with exact projected prompts, fake host catalog and real policy adapter.
Capture serialized recommendations and token metrics. Rerun the packaged plugin
baseline with the production feature still disabled.

**Exit gate:** 100% expected parity for the agreed source fixture inventory, with
only explicitly approved token-estimator differences; no network/model calls.

### M3 — Bind model discovery to the customer's host session

**Deliverables**

- Implement the supported metadata adapter proven in M0 on the joined session.
- Implement any required extension-to-runtime bridge with strict session/review
  association, narrow access, bounded metadata and no caller-supplied model claims.
- Implement session-scoped catalog cache, refresh, timeout/cancellation, provenance,
  and independent unavailable states for current model versus roster.
- Do not change evaluation-worker isolation or use its configured model as fallback.

**Validation:** current-model read changes correctly; host/account/session scoping;
catalog eligibility; unsupported API; auth failure; empty/duplicate/malformed data;
timeout; restart; stale cache; cross-session replay; spoofed tool/prompt IDs rejected.

**E2E after M3:** fake-host packaged tests expose model A, then B, and verify reads
track only that session with zero model-set or customer-session-create requests.
Live CLI/Desktop smoke: compare observed ID to the actual customer host selector,
change it manually, refresh and verify; record host/SDK versions and API evidence.

**Exit gate:** supported-host current-model provenance is demonstrated. Failure on
an intended supported host is a release blocker, not permission to infer its model.

### M4 — Wire exact recommended prompts and lifecycle freshness

**Deliverables**

- Invoke selection after the final automatic/configured payload is materialized.
- Bind the exact prompt digest, projection/review revision, host snapshot and policy
  version; persist only a bounded sidecar result, not another prompt/evidence copy.
- Integrate suggested, edited, rescore, original, restored-evidence and configured
  handoff paths. Preserve current gates and user choices.
- Add latest-result-wins cancellation and an immediate stale transition for edits.
- Disable concrete advice when required metadata is missing; do not disable the
  existing context workflow merely because an advisory service failed.

**Validation:** assert selection input equals exact projected bytes; no originals,
receipt metadata or old edit appended; rescore/evidence invalidation; out-of-order
results; multi-tab changes; approval invariants; no gate bypass on advice failures.

**E2E after M4:** packaged paste → suggestion → captured selection input → edited
prompt → refreshed advice → exact send. Repeat original, rescore, cancel, evidence
addition and configured handoff. Compare digests and UTF-8 bytes at every boundary.

**Exit gate:** advice never describes a different payload as current; sends remain
byte-exact and no model-switch call occurs.

### M5 — Attach model and token results to final output screens

**Deliverables**

- Add the shared advice projection to paste summary, configured receipt/facts and
  both existing UI surfaces; keep recommendation prose outside prompt contents.
- Render current/suggested model, reasons, original/selected tokens, savings or
  increase, capacity provenance, and pending/stale/unavailable states.
- Expose refresh without model switching. Keep existing decision controls.
- Add safe escaping, accessibility, long-label handling and narrow-screen layouts.

**Validation:** strict API compatibility, renderer parity, Unicode token numbers,
zero/increased counts, absent capacity, gather-evidence versus model advice,
untrusted model labels, accessibility and duplicate/stale result suppression.

**E2E after M5:** real browser automation against the bundled canvas and configured
review server. Assert visible text, edit/refresh/rescore controls, stale indicators,
keyboard use and send capture. Save screenshots and a live-host smoke recording.
String-based HTML tests alone do not satisfy this milestone.

**Exit gate:** final screen shows accurate prompt-bound model/token advice across
all supported states, without changing the approved prompt or host model.

### M6 — Port bounded semantic model-fit advice as an opt-in

**Deliverables**

- Port the source ambiguity gate, allowed capability choices, strict response
  validation, abstention, deadline and cancellation behavior for model selection.
- Keep deterministic advice default; configure semantic calls separately and off by
  default. Availability does not authorize a call without explicit opt-in.
- Retain source default budgets of 1,500 input tokens, 160 output tokens and 2,000 ms,
  with documented estimator/enforcement limits. These are adviser-call limits,
  not customer prompt/output recommendations.
- Use a separately identified `SemanticAdviserPort`. If an isolated adviser session
  is necessary and authorized, it must be tool-free and must never become the source
  of the customer's current model. Do not copy wrapper session ownership wholesale.
- Allow only prevalidated candidate/capability outcomes; no invented model IDs,
  gate overrides, prompt rewriting, arbitrary context retrieval or model switching.
- Do not port source semantic context-reduction/evidence-selection actions into the
  new selector: existing context preparation remains the sole owner of that behavior.

**Validation:** resolved deterministic cases make zero adviser calls; opt-out,
over-budget, timeout, malformed output, unlisted candidate, missing evidence,
integrity failure and provider error abstain safely. Record adviser identity and
status separately from current/recommended customer model.

**E2E after M6:** full packaged review with fake adviser success, abstention, timeout
and invalid response; one approved live adviser smoke using synthetic non-sensitive
input. Assert no tool permissions, no prompt mutation and unchanged customer model.

**Exit gate:** optional model-fit behavior is covered and bounded. If host policy
prevents a live adviser, record that as blocked scope rather than claiming full
source parity; deterministic release status must be labeled separately.

### M7 — Harden regression, privacy, performance, and recovery

**Deliverables**

- Complete session isolation, stale-response rejection, restart/migration, bounded
  storage/cache, maximum-input and catalog-revocation tests.
- Add regression coverage for legacy receipts, all existing CQ/gate/retrieval
  invariants and worker isolation; the feature switch safely removes advice.
- Measure local deterministic overhead and bounded host/adviser delays. Adopt a
  target of p95 under 100 ms for selection over agreed ordinary fixtures, excluding
  existing preparation and external latency; record hardware, sizes and samples.
  Maximum-input responsiveness and cancellation need separate measured limits.
- Verify no prompt/evidence/credentials/account details in diagnostics or telemetry.

**Validation:** full suite plus race/failure injection; UTF-8/CRLF/emoji/large prompts;
malicious model labels/policy entries; no model auto-routing; observed timings;
same policy/catalog/input yields deterministic output excluding observation IDs.

**E2E after M7:** repeated packaged sessions, two simultaneous customer sessions,
model change between review/continue, restart during pending advice, catalog access
revocation, cancelled requests and unavailable services; browser assertions plus
send/model-operation capture. Test with source checkout absent.

**Exit gate:** zero new safety/isolation regressions; performance and recovery
evidence recorded; feature-off rollback verified against stored new/legacy reviews.

### M8 — Release validation, documentation, and rollout

**Deliverables**

- Update plugin installation/usage, policy authoring, troubleshooting and scope docs.
- Document supported host/SDK versions, known capability limitations, estimates,
  advisory-only semantics, offline simulation and separate semantic opt-in.
- Build the distributable, test an external clean copy, install the built artifact
  into each supported host inventory and restart the host before validation.
- Roll out deterministic advice to a pilot cohort first; enable optional semantic
  advice only under its separate policy. Provide feature-off rollback instructions.

**Validation:** review every milestone record and approved parity exception; source
attribution/notices; complete acceptance matrix; no unrecorded skipped/blocked gates.

**E2E after M8:** release-candidate browser and packaged suites, plus real Copilot
CLI and Desktop journeys on each claimed supported OS. Verify current model against
host selector, recommendation availability, final token card, edits/original/rescore,
configured approval/handoff, cancellation and unchanged host model.

**Exit gate:** every required milestone is validated; complete release evidence is
attached. A missing host API/live test remains a blocker or a documented support
restriction, never an implicit pass.

## 7. Validation and E2E protocol applied after every milestone

### Commands and test layers

Existing target commands are `npm run typecheck`, `npm run build`, and `npm test`.
The last already builds and runs the root Node test suites; avoid redundant builds
within the same run unless validating a rebuilt artifact.

Source parity uses its existing `npm run typecheck`, `npm run build`, and `npm test`
(Vitest). Do not port source test-runner wiring into the target; translate fixtures
and assertions to the target Node test conventions.

Run and record, in order:

1. Owning unit/contract suites and architectural boundary tests.
2. Application/adapter integration suites, including unsupported-host cases.
3. Typecheck and complete target regression suite.
4. Packaged E2E using an external bundle copy, fake host and captured sends.
5. Browser E2E for customer-visible states once introduced; baseline browser journey
   for earlier milestones. Use a repeatable development-only browser harness.
6. Real-host smoke for each claimed host, including unavailable/degraded behavior;
   expand to the claimed OS matrix for release. Credentials remain in the host.

M1 adds `npm run test:model-selection`; it builds the artifact and runs deterministic
unit/workflow/packaged scenarios without live inference, plus existing bundle and
host-harness regressions.
Add the browser command when the browser harness is introduced. These are proposed
browser test entry points, **not commands currently present in the repository**.

Reuse and extend [packaged pipeline E2E](../tests/pipeline-plugin-e2e.test.ts#L1),
[plugin bundle tests](../tests/plugin-bundle.test.ts#L1),
[paste workflow tests](../tests/paste-workflow.test.ts#L1),
[paste canvas tests](../tests/paste-canvas.test.ts#L1),
[pipeline binding tests](../tests/pipeline-paste-binding.test.ts#L1),
[plugin boundary tests](../tests/plugin-boundaries.test.ts#L1), and
[worker tests](../tests/plugin-copilot.test.ts#L1).

### Milestone validation record template

Create a distinct record per milestone during implementation. Each must contain:

- Milestone ID, scope delivered, source SHA, target SHA and dirty-tree diff status.
- Date, reviewer, OS, Node/npm versions, SDK version, host version and install source.
- Acceptance criteria mapped to test IDs, fixture IDs and expected outcomes.
- Commands actually executed, exit codes, pass/fail/skip counts and log locations.
- Source-versus-target parity results and explicitly approved behavioral differences.
- Packaged E2E send captures: exact prompt/digest and model-operation assertions.
- Browser results/screenshots; actual-host model observations and refresh evidence.
- Failure/degraded-path checks, performance measurements and security observations.
- Defects, unsupported capabilities, blocked/skipped tests and remediation owner.
- Final status: **NOT RUN / PASS / FAIL / BLOCKED**, with sign-off and rollback check.

Unit tests are not an E2E substitute. Mock-host success is not live-host success.
Do not mark the milestone PASS if a required test was skipped for missing auth,
missing SDK capability or missing host installation; record BLOCKED explicitly.

## 8. Minimum acceptance matrix

| Scenario | Expected result |
| --- | --- |
| Exact transformation on suggested prompt | MF-01 eligible tool-suitable advice or justified keep-current. |
| Routine task with supplied evidence | MF-02 eligible fast advice; no inference from short length alone. |
| Small security/concurrency task | Routine downgrade vetoed. |
| Multiple reasoning indicators | MF-03 source-parity classification and eligible reasoning advice. |
| Prompt at 70% known capacity | MF-04 pressure; replacement has required headroom or explicit no-candidate warning. |
| MF-02 and MF-03 disagree | Keep current under equal-priority conflict policy. |
| MF-04 disagrees with task-fit advice | Highest-priority source policy preserved; capacity warnings remain visible. |
| Missing evidence / blocked gate | Evidence first / blocked disclosure; model advice cannot authorize handoff. |
| Unknown current model | No guessed ID or concrete recommendation; prompt tokens remain available. |
| Known current model, unknown roster | Current model displayed; recommendation unavailable. |
| Uncurated/unreliable/unavailable model | Not recommended; bounded exclusion reason. |
| Edit differs from suggested/original | Token count and advice bound to exact edited bytes; old result stale. |
| Continue original | Original-specific metrics/advice; exact original send. |
| Rescore / restore / added evidence | New generation; prior approval/advice invalidation follows existing rules. |
| Host model changes | Host-sourced refresh; no plugin model switch. |
| Two sessions or stale response | No cross-session leakage or old-result overwrite. |
| Unicode, zero savings, larger edit | Consistent tokenizer method; accurate estimate labels and size increase display. |
| Semantic opt-out / unavailable / invalid | Deterministic result retained or safe abstention; no implicit call. |
| Malicious labels or prompt instructions | Escaped UI; host metadata remains trusted boundary; no model-ID injection. |
| Cancel / close before continue | No send; pending advice cancelled. |
| Feature disabled / legacy state | Current workflow still functions; no migration break or silent routing. |

## 9. Definition of complete

The full port is complete only when MF-01–04, capability policy/catalog semantics,
model-fit semantic opt-in behavior, host-only current-model discovery, exact-prompt
selection, both final UI surfaces, API projections, freshness and compatibility are
implemented and all M0–M8 validation/E2E gates have recorded outcomes satisfying
release criteria.

This document alone does not claim those features or tests exist yet. It is the
implementation sequence and acceptance contract for delivering them safely.