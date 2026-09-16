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
| Raw/prepared lineage mismatch | Delta rejected |
| Prepared report not parented to raw snapshot | Delta rejected |

## Initial ten-fixture shadow result

Generated locally on 2026-09-16 from the existing synthetic corpus. These are descriptive implementation results, not calibration evidence.

| Fixture | Profile | V1 | V2 raw | V2 prepared | Effective v2 | Delta | Prepared cap/gate |
|---|---|---:|---:|---:|---|---:|---|
| unit-mismatch | test-failure | 33 | 32 | 35 | triage-only | +3 | none |
| integration-refused | test-failure | 33 | 28 | 30 | triage-only | +2 | none |
| runtime-uninitialized | runtime-exception | 64 | 35 | 38 | triage-only | +3 | none |
| build-module | build-ci-failure | 49 | 33 | 37 | triage-only | +4 | none |
| service-config | operational-incident | 33 | 31 | 33 | triage-only | +2 | none |
| issue-code-return | implementation-request | 0 | 35 | 37 | triage-only | +2 | missing-current-validation |
| missing-evidence | runtime-exception | 0 | 16 | 19 | insufficient | +3 | no-objective-artifact; no-reproduction-or-immutable-occurrence |
| conflicting-outcomes | runtime-exception | 33 | 30 | 33 | triage-only | +3 | none |
| truncated-trace | runtime-exception | 64 | 34 | 37 | triage-only | +3 | material-truncation |
| tampered-package | runtime-exception | 33 | 31 | 31 | blocked | 0 | no-reproduction-or-immutable-occurrence; failed-integrity |

The intentionally conservative v2 results reflect missing trusted target, validation, correlation, and security facts in the legacy synthetic fixture format. They must not be interpreted as model-quality regressions.
