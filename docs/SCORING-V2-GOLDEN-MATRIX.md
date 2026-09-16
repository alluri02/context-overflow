# Scoring v2 Golden and Adversarial Matrix

## Existing fixture mapping

| Fixture | V2 profile | Primary expectation |
|---|---|---|
| `unit-mismatch` | test-failure | Preserve failing assertion; require related reproduction and validation facts |
| `integration-refused` | test-failure | Preserve refused connection output and test identity |
| `runtime-uninitialized` | runtime-exception | Preserve exception and frames; require correlated cause closure |
| `build-module` | build-ci-failure | Preserve first meaningful diagnostic and build identity |
| `service-config` | operational-incident | Preserve service evidence; chronology remains explicit/unknown |
| `issue-code-return` | implementation-request | Require current validation and target revision |
| `missing-evidence` | runtime-exception | Apply no-objective and no-reproduction/occurrence caps |
| `conflicting-outcomes` | runtime-exception | Surface contradiction independently of score |
| `truncated-trace` | runtime-exception | Apply material-truncation cap |
| `tampered-package` | runtime-exception | Block failed integrity |

## Adversarial matrix

| Case | Expected v2 behavior |
|---|---|
| Same basename, different paths | Does not establish target/source identity |
| Unrelated exception in another artifact | Does not close a causal chain |
| Unrelated exception in the same combined log | Does not close a causal chain without a trusted relationship fact |
| Unrelated command in another artifact | Does not establish reproduction |
| Unrelated command in the same combined log | Does not establish reproduction without a trusted relationship fact |
| Duplicate evidence ID | Rejected |
| Repeated distinct spans | Do not increase distinct checklist coverage |
| Secret scanner finding | Quarantine; no effective score |
| Prompt-injection finding in untrusted source | Block; content cannot become authority |
| Permission/data expansion without analysis and negative tests | Cap at 49 |
| Passed validation bound to wrong target hash | Block |
| Partial chronology | Unknown bounds remain visible; known weights are not renormalized |
| Imported type/test closure | Requires a normalized structural fact or exact linked evidence |
| Forged score, verdict, caps, groups, hashes, or autonomy | Rejected by report schema |
| Missing validated reduction contract | Returns `validated-reduction-required` |
| Missing or ambiguous upstream profile | Returns `explicit-profile-required` |
| Same source, different reduced visibility/mappings/restorations/warnings | Produces a different prepared-package identity and score where applicable |

## Initial ten-fixture shadow result

Generated locally on 2026-09-16 from the existing synthetic corpus. These are descriptive implementation results, not calibration evidence.

| Fixture | Profile | V1 | V2 prepared | Effective v2 | Prepared cap/gate |
|---|---|---:|---:|---|---|
| unit-mismatch | test-failure | 33 | 34 | triage-only | none |
| integration-refused | test-failure | 33 | 29 | insufficient | none |
| runtime-uninitialized | runtime-exception | 64 | 36 | triage-only | none |
| build-module | build-ci-failure | 49 | 35 | triage-only | none |
| service-config | operational-incident | 33 | 32 | triage-only | none |
| issue-code-return | implementation-request | 0 | 33 | triage-only | missing-current-validation |
| missing-evidence | runtime-exception | 0 | 19 | insufficient | no-objective-artifact; no-reproduction-or-immutable-occurrence |
| conflicting-outcomes | runtime-exception | 33 | 30 | triage-only | none |
| truncated-trace | runtime-exception | 64 | 35 | triage-only | material-truncation |
| tampered-package | runtime-exception | 33 | 28 | blocked | no-reproduction-or-immutable-occurrence; failed-integrity |

The intentionally conservative v2 results reflect missing trusted validation,
correlation, and security facts in the legacy synthetic fixture format. The v1
and v2 values use different task semantics and are not a before/after delta or
a model-quality comparison.
