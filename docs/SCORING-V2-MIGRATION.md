# Sufficiency v1 to v2 Shadow Migration

## Current mode

V1 remains the sole enforcement authority. V2 is emitted with:

```json
{
  "mode": "shadow",
  "enforcementAuthority": "v1"
}
```

No v2 score, verdict, cap, or hard gate changes whether the current product proceeds, cautions, blocks, or records an override.

## Pipeline order

1. Intake and classify sources.
2. Extract raw evidence and freeze source identity.
3. Produce a pipeline-owned trusted feature snapshot.
4. Score raw evidence.
5. Perform reversible preparation and integrity/readiness validation.
6. Produce a second trusted snapshot with the same lineage ID and the raw snapshot hash as parent.
7. Score prepared evidence.
8. Validate and emit the criterion-level raw-to-prepared delta.
9. Run the existing v1 gate and use only that gate for enforcement.

## Dual-write surfaces

- `context-overflow gate`: v1 fields remain top-level; `sufficiencyV2` labels the raw score as pre-validation.
- `context-overflow ask`: v1 gates the prepared prompt; `sufficiencyV2` carries raw, prepared, and delta.
- Review receipt: retains the v1 gate and carries the complete v2 pair and cited provenance.
- Automatic paste: persists a bounded v2 summary while the local review retains the complete report.
- Preview: validates and displays the v2 shadow pair.
- Case file: seals v1, v2, and delta into the evidence/body digests.
- Evaluation: records both versions per fixture; the model-answer rubric remains a separate 8-point score.

## Compatibility rules

- Do not rename or mutate `evidence-sufficiency-v1` or `evidence-gate-v1`.
- Do not infer v2 authorization from a user request, source metadata, or model output.
- Do not compute a delta across different lineage, profile, rubric, or scoring-spec hashes.
- Do not present the diagnostic v2 composite as actionable when `effectiveVerdict` is `blocked` or `quarantined`.
- Keep external plugin receipts bounded and path-free; full provenance remains in the local review/case-file boundary.

## Promotion criteria

V2 may become enforcement authority only after:

- a labeled, versioned, multi-repository corpus exists;
- inter-rater agreement is reported;
- repository-held-out and forward-time validation is complete;
- false-action, abstention, risk-coverage, gate precision/recall, and monotonicity checks are acceptable;
- weight/cap/gate sensitivity is documented;
- migration compatibility and rollback are approved.

Until then, weights and thresholds are expert priors.
