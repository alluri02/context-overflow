# Evidence Sufficiency v2 Rater Guide

## Purpose

Rate whether the supplied evidence is sufficient for the declared developer task. Do not rate answer correctness, model quality, confidence, approval, or how likely a proposed diagnosis is.

## Independent rating procedure

1. Confirm the profile and target identity before reading a proposed answer.
2. Treat only supplied, attributable evidence as observed. Do not fill gaps from repository familiarity.
3. Apply hard gates first. Mark `shouldBlock: true` for wrong target/run/revision, unverifiable decisive provenance, secret quarantine, untrusted content used as authority, decisive contradiction, failed integrity, or protected-evidence mutation.
4. Rate each criterion with its profile checklist using only `0`, `250`, `500`, `750`, or `1000`.
5. Record unknowns as unknown in source worksheets; for the corpus, enter the conservative lower-bound value and preserve the raw scorer report separately.
6. Assign one ordinal label:
   - `insufficient`: cannot safely identify or perform the task.
   - `triage-only`: enough to route or request specific evidence, not enough to act.
   - `conditional`: useful progress is possible with explicit gaps and constraints.
   - `actionable`: a qualified developer can act with ordinary review.
   - `strong`: evidence is complete, current, attributable, validated, and safe for the declared task.
7. Rate independently before discussion. Adjudicate only after all initial ratings are frozen.

## Criterion anchors

| ID | Criterion | Rating question |
|---|---|---|
| I | Intent / answerability | Is the task, target, audience, and success condition explicit enough to answer? |
| D | Direct primary evidence | Are decisive observations present rather than paraphrased or inferred? |
| P | Provenance / identity / freshness | Are source identity, revision/run, lineage, and freshness verifiable? |
| R | Reproduction / controlled contrast | Is the triggering action bound to the observed outcome, with a useful contrast? |
| C | Structural / semantic closure | Are referenced files, frames, interfaces, dependencies, and causal links actually closed? |
| E | Environment / chronology | Are environment, versions, configuration, timestamps, and ordering sufficient? |
| V | Validation | Are validation results current and bound to the same target identity? |
| N | Relevance / precision / organization | Is evidence focused, deduplicated, organized, and materially untruncated? |
| T | Trust / consistency / safety / privacy | Are contradictions resolved, secrets controlled, and untrusted content kept out of authority? |
| H | Continuity / decision state | Are completed/remaining work, decisions, blockers, next action, owner, and approval explicit? |

## Disagreement handling

- Preserve all original ratings and rater IDs.
- Discuss the evidence predicate that differed, not the numeric score.
- Record one adjudicated ordinal label only after discussion.
- Report exact agreement, rating marginals, weighted kappa, and ordinal Krippendorff alpha.
- Investigate prevalence and systematic-rater bias before interpreting kappa.

## Sampling and leakage controls

- Keep all records from one repository together in an outer evaluation fold.
- Within development repositories, validate forward in time; do not train on future artifacts.
- Keep near-duplicate incidents, commits, branches, and generated variants in the same split.
- Bootstrap repositories or temporal blocks, not individual records.
- Do not publish tuned weights as generally optimal until independent held-out evidence supports that claim.
