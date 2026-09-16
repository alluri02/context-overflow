# Plan: CI Failure vs Bug-Fix Classifier Layer

## 1. Objective

Implement a deterministic classifier that runs before signal-based processing (noise, gap, conflict) and categorizes each incoming user prompt as:

- `ci_failure`: The primary request is to diagnose or fix an automated build, test, check, workflow, pipeline, or job.
- `bug_fix`: The primary request is to correct defective product or runtime behavior.

Because the categories can overlap, classification must follow the user’s **primary requested outcome**, rather than simply detecting logs, exceptions, tests, or source-code references.

The classifier should also produce confidence and decision evidence for observability and future model training. The result of the classification will be sent to the sufficiency score calculating layer.

---

## 2. Classifier contract

### Input

```text
User prompt as unmodified text
```

### Output

```json
{
  "label": "ci_failure",
  "confidence": 0.94,
  "decision_type": "explicit_rule",
  "ci_score": 15,
  "bug_fix_score": 2,
  "matched_features": [
    "explicit_ci_failure",
    "github_actions_reference",
    "ci_exit_code_signature"
  ],
  "ambiguous": false
}
```

### Required fields

| Field | Purpose |
|---|---|
| `label` | Final routing label: `ci_failure` or `bug_fix` |
| `confidence` | Normalized confidence between 0 and 1 |
| `decision_type` | Whether the result came from an override, score, or fallback |
| `ci_score` | Accumulated CI evidence |
| `bug_fix_score` | Accumulated bug-fix evidence |
| `matched_features` | Explainable list of evidence used |
| `ambiguous` | Indicates whether the binary result was a low-confidence fallback |

Downstream actions should normally consume `label`. Logging and evaluation systems should retain the remaining fields.

---

## 3. Processing pipeline

```text
Raw prompt
   ↓
Normalization
   ↓
Prompt segmentation
   ↓
Feature extraction
   ↓
Explicit-intent overrides
   ↓
Weighted scoring
   ↓
Ambiguity detection
   ↓
Binary fallback
   ↓
Classification result
```

Each stage must remain independently testable.

---

## 4. Stage 1: Normalize the prompt

Perform normalization without destroying information needed for classification:

- normalize line endings
- remove or separately record ANSI control sequences
- normalize repeated whitespace outside code blocks
- preserve original capitalization if provider or tool names depend on it
- retain URLs, paths, filenames, exit codes, and command names
- identify fenced code blocks
- detect highly structured unfenced log sections
- avoid stemming or normalization that merges materially different terms

Keep both the original prompt and normalized representation available during processing.

---

## 5. Stage 2: Segment the prompt

Split the input into logical regions:

### User narrative

Natural-language instructions and descriptions written by the user.

Examples:

```text
The PR checks are failing.
Users receive a 500 when uploading an image.
Please fix the workflow.
```

### Log or trace content

Structured diagnostic content such as:

- CI job logs
- test output
- compiler output
- stack traces
- shell output
- timestamp-prefixed events
- application logs

### References

Extract structured references separately:

- URLs
- source paths
- workflow configuration paths
- class and function names
- job, step, or stage names
- issue and pull-request references
- commands and exit codes

Narrative evidence should receive more weight than repeated text inside logs.

---

## 6. Stage 3: Extract features

Features should represent concepts, not raw keyword frequencies. Repeated occurrences of the same feature should be capped.

### CI-intent features

Detect explicit requests such as:

- CI is failing
- fix the pipeline
- debug the workflow
- make the build green
- make the checks pass
- investigate the failed job
- PR checks are red
- works locally but fails in CI
- rerun or repair a failed automated check

Feature examples:

```text
explicit_ci_failure
make_checks_pass
ci_only_failure
failed_automated_job
```

### CI-system features

Detect references to:

- GitHub Actions
- Azure Pipelines
- Jenkins
- Buildkite
- CircleCI
- GitLab CI
- TeamCity
- Travis CI
- CodeBuild
- other configured automation providers

Provider names should be strong evidence only when combined with a failure, diagnosis, configuration, or remediation context.

### CI-entity features

Detect automation-specific concepts:

- workflow
- pipeline
- runner
- agent
- job
- stage
- step
- required check
- matrix build
- build number
- run ID
- artifact
- test shard
- merge queue

Generic words such as `test`, `build`, `failure`, and `error` must not independently determine the class.

### Workflow-file features

Detect paths such as:

```text
.github/workflows/*
azure-pipelines.yml
.gitlab-ci.yml
Jenkinsfile
.circleci/config.yml
buildkite.yml
.travis.yml
```

A request whose primary modification target is an automation configuration file is strong CI evidence.

### CI-log features

Detect signatures such as:

```text
##[error]
##[section]
Process completed with exit code
Job failed: exit code
Finished: FAILURE
BUILD FAILED
Runner version
Agent name
Uploading artifacts
Downloading artifacts
Checking out repository
Run actions/checkout
```

Also detect structural evidence:

- runner environment initialization
- checkout/install/build/test/upload phases
- timestamped command execution
- step headings
- environment matrices
- automated artifact handling

CI-log structure should support an existing CI classification, but logs alone should generally not override explicit product intent.

### Bug-intent features

Detect direct descriptions of incorrect behavior:

- expected X but received Y
- should do X
- currently does Y
- incorrectly returns
- regression
- reproduction steps
- only happens when
- crashes when
- fails for users who
- incorrect state or calculation
- data loss or corruption

Feature examples:

```text
expected_actual_mismatch
product_regression
reproduction_steps
incorrect_runtime_behavior
```

### Product-context features

Detect references to:

- users or customers
- production
- user interface behavior
- API requests and responses
- application state
- authentication behavior
- database state
- incorrect calculations
- runtime crashes
- browser or device behavior
- endpoint contract violations

### Code-target features

Extract:

- source file paths
- classes
- functions
- methods
- line numbers
- components
- endpoints

These features identify the likely remediation target but should not independently decide the category. Both CI failures and bug fixes can point to application code.

### Stack-trace features

Detect stack traces but classify their provenance separately:

```text
stack_trace_present
stack_trace_in_ci_context
stack_trace_in_production_context
stack_trace_without_context
```

A stack trace by itself is ambiguous evidence.

---

## 7. Stage 4: Apply explicit-intent overrides

Explicit intent should take precedence over weighted scoring.

### CI override

Classify as `ci_failure` when the user explicitly asks to repair or diagnose an automated workflow, check, pipeline, build, job, or CI-only failure.

Example:

> Fix the failing GitHub Actions check. The failure points to `UserService.save()`.

Result:

```text
ci_failure
```

The application function may contain the root cause, but the requested action is to make an automated check pass.

### Bug-fix override

Classify as `bug_fix` when the primary request describes defective product behavior, even if CI also reproduces it.

Example:

> Customers receive duplicate charges. The integration test for this behavior also fails in CI.

Result:

```text
bug_fix
```

### Primary-intent priority

Use this precedence:

1. Explicit requested outcome
2. Described product or automation context
3. Primary target of the requested change
4. Log provenance
5. General keywords

---

## 8. Stage 5: Weighted scoring

When no explicit override applies, calculate independent scores.

### CI score

| Feature | Weight |
|---|---:|
| Explicit failing CI/pipeline/workflow/job/check | +8 |
| Request to make build or checks pass | +8 |
| Works locally but fails in CI | +8 |
| CI provider combined with failure context | +6 |
| Workflow configuration path | +6 |
| CI run or job URL | +6 |
| CI-specific terminal signature | +4 |
| Runner/job/stage/step combined with failure | +3 |
| Generic build or test output | +1 |
| Production or customer context | −5 |
| Explicit product expected-versus-actual behavior | −4 |

### Bug-fix score

| Feature | Weight |
|---|---:|
| Explicit incorrect product behavior | +8 |
| Expected-versus-actual statement | +7 |
| Product reproduction steps | +6 |
| Production, customer, or user-facing failure | +6 |
| Regression in a named component | +5 |
| Request to change source behavior | +4 |
| Runtime stack trace without CI context | +2 |
| Explicit pipeline, check, or job objective | −7 |
| Workflow configuration as primary target | −5 |

Weights should be configuration-driven so they can be tuned without changing classifier logic.

---

## 9. Prevent evidence inflation

Repeated log lines must not dominate the score.

Apply the following controls:

- count each semantic feature once per prompt
- optionally allow a small capped repetition bonus
- do not score every occurrence of `FAILED`, `ERROR`, or `exception`
- do not let a large log outweigh explicit narrative intent
- deduplicate equivalent phrases
- assign lower weights to evidence found only inside logs

For example, 200 occurrences of `FAILED` should produce one `generic_failure_output` feature, not 200 score additions.

---

## 10. Stage 6: Make the scored decision

Initial thresholds:

```text
If CI score >= 7
and CI score exceeds bug-fix score by at least 3:
    classify as ci_failure

If bug-fix score >= 6
and bug-fix score exceeds CI score by at least 2:
    classify as bug_fix

Otherwise:
    mark as ambiguous
```

The asymmetric margins account for the fact that CI evidence is often more structurally identifiable, while bug-fix prompts may use less standardized language.

Thresholds must be calibrated against real labeled prompts rather than treated as permanent values.

---

## 11. Stage 7: Handle ambiguity

Maintain an internal ambiguous state even if downstream routing requires a binary label.

### Recommended fallback

```text
Ambiguous with reliable CI provenance:
    ci_failure

Ambiguous without reliable CI provenance:
    bug_fix
```

Reliable CI provenance includes:

- CI provider run URL
- workflow configuration path
- explicit runner/job metadata
- recognizable CI-specific log signatures
- explicit reference to a pipeline or automated check

Examples:

| Prompt | Internal state | Returned label |
|---|---|---|
| Stack trace with no surrounding context | Ambiguous | `bug_fix` |
| Build output with no provider or pipeline context | Ambiguous | `bug_fix` |
| CI run URL followed by logs | Ambiguous with CI provenance | `ci_failure` |
| “Fix failing test” with no CI reference | Ambiguous | `bug_fix` |

Set `ambiguous: true` and lower the confidence whenever fallback logic is used.

---

## 12. Special-case policies

### Failing tests

- A test failing in an explicitly named pipeline or check: `ci_failure`
- A test failing locally without CI context: `bug_fix`
- A test exposing incorrect application behavior: `bug_fix`
- A request focused on stabilizing pipeline test execution: `ci_failure`

### Flaky tests

- Flakiness caused by runner timing, environment setup, test isolation, or automation configuration: `ci_failure`
- Flakiness exposing a product race condition or customer-facing defect: `bug_fix`

### Compilation failures

- Compilation failure in a workflow, pipeline, or PR check: `ci_failure`
- Request to correct invalid application code without automation context: normally `bug_fix`, with reduced confidence if the prompt contains only compiler output

### Dependency failures

- Installation, restore, registry, cache, version, or lockfile failure occurring on a runner: `ci_failure`
- Runtime incompatibility causing incorrect application behavior: `bug_fix`

### Environment-specific failures

- “Works locally but fails in CI”: `ci_failure`
- “Works in development but fails in production”: `bug_fix`

### Source-code root causes in CI

Do not reclassify a CI request as a bug fix merely because the failing stack trace references application code.

---

## 13. Confidence calculation

Confidence should reflect the quality and separation of evidence, not prompt length.

Inputs may include:

- explicit override presence
- strongest matched feature
- score margin
- number of independent evidence groups
- presence of contradictory evidence
- whether fallback logic was required
- whether evidence came from narrative or only from logs

Suggested confidence bands:

| Confidence | Meaning |
|---|---|
| `0.90–1.00` | Explicit and unambiguous intent |
| `0.75–0.89` | Multiple consistent evidence groups |
| `0.60–0.74` | Moderate evidence with limited contradiction |
| `0.50–0.59` | Binary fallback from an ambiguous result |

Do not report high confidence solely because a long log contains many repeated matches.

---

## 14. Explainability and observability

For every classification, record:

- final label
- confidence
- ambiguity status
- classifier version
- matched features
- applied override or threshold
- CI and bug-fix scores
- score margin
- feature source: narrative, reference, or logs
- processing duration
- eventual human correction, when available

Do not log sensitive raw prompts unless the system’s privacy and retention requirements explicitly permit it. Feature-level telemetry may be sufficient for tuning.

---

## 15. Rule configuration

Keep the following outside the central decision logic:

- CI provider names
- provider URL patterns
- workflow-file patterns
- CI log signatures
- product-behavior patterns
- feature weights
- score thresholds
- fallback policy
- classifier version

This allows rule tuning, provider additions, and threshold changes without restructuring the classifier.

Every rule should have:

```text
rule identifier
description
input region
matching pattern or condition
feature emitted
weight
maximum occurrence count
examples that should match
examples that should not match
```

---

## 16. Test plan

### Unit tests

Test each feature extractor independently:

- explicit CI phrasing
- product expected-versus-actual phrasing
- workflow paths
- CI provider URLs
- stack-trace detection
- log segmentation
- repeated-match capping
- conflicting evidence
- score thresholds
- confidence calculation

### Table-driven classification tests

Maintain representative prompts with expected labels and confidence ranges.

Required groups:

1. Explicit CI failures
2. Explicit product bugs
3. CI logs with minimal narrative
4. Production logs
5. Stack-trace-only prompts
6. Failing tests
7. Flaky tests
8. Compilation failures
9. Dependency failures
10. Workflow configuration requests
11. Product bugs reproduced in CI
12. CI failures rooted in application code
13. Prompts containing both categories
14. Very short prompts
15. Large pasted logs
16. Provider names used outside CI context

### Boundary tests

Create cases immediately above and below every scoring threshold. Verify that repeated log entries cannot alter a result after the feature cap is reached.

### Regression tests

Every confirmed misclassification should become a permanent regression case before rules or weights are changed.

---

## 17. Evaluation dataset

Create a labeled dataset even while the implementation remains heuristic.

Each example should include:

```text
prompt
expected label
primary intent
CI provenance present
logs present
stack trace present
overlap present
annotator confidence
classifier result
classifier confidence
```

Use at least two reviewers for ambiguous examples. Define annotation rules before labeling so reviewers classify overlap consistently.

Keep related or near-duplicate prompts in the same dataset partition. Logs from the same failure must not be split across tuning and evaluation sets.

Track:

- overall accuracy
- precision and recall by category
- confusion matrix
- accuracy for log-heavy prompts
- accuracy for stack traces
- accuracy for failing-test prompts
- ambiguous-result rate
- accuracy of forced binary fallbacks
- high-confidence error rate

The most important metric should be **high-confidence error rate**, because confidently routing a request incorrectly is more damaging than identifying it as ambiguous.

---

## 18. Rollout phases

### Phase 1: Rule development

- implement normalization and segmentation
- implement feature extraction
- configure initial rules and weights
- implement overrides, scoring, and fallback
- build unit and table-driven tests

### Phase 2: Offline evaluation

- label representative historical prompts
- run the classifier against the dataset
- inspect false positives and false negatives
- tune rules, caps, weights, and thresholds
- freeze an initial classifier version

### Phase 3: Shadow mode

- execute the classifier without controlling downstream actions
- compare predictions with actual handling or human labels
- capture ambiguous and incorrect classifications
- avoid tuning directly against isolated examples without regression coverage

### Phase 4: Controlled routing

- enable automatic routing for high-confidence classifications
- send low-confidence classifications through the defined fallback path
- monitor category distribution and high-confidence errors

### Phase 5: Full classifier layer

- make the classifier the standard pre-action routing layer
- retain versioned rule configuration
- periodically review errors and category drift
- preserve collected labels for future statistical classifiers

---

## 19. Completion criteria

The heuristic classifier is ready for downstream use when:

- explicit-intent precedence behaves consistently
- all decisions include explainable evidence
- repeated logs cannot inflate scores
- stack traces are interpreted using provenance
- overlap cases follow the documented primary-intent policy
- ambiguous results are identifiable internally
- thresholds are validated against a held-out dataset
- high-confidence classifications meet the required accuracy target
- every production misclassification can be reproduced as a regression test
- classifier rules and results are versioned for future comparison