# Sufficiency v1 to v2 Shadow Migration

## Current mode

V1 remains the sole enforcement authority. V2 runs only on a reduced package
after the reducer has completed integrity validation. A v2 result is explicitly
tagged:

```json
{
  "status": "scored",
  "mode": "shadow",
  "enforcementAuthority": "v1"
}
```

If the trusted upstream classification is missing or ambiguous, or reduction
has not been validated, the result is `status: "unavailable"` with a machine
readable reason. The scorer never guesses a profile from reduced prompt text.

## Pipeline order

1. Intake and classify sources upstream.
2. Determine the required-evidence obligations and one task profile.
3. Extract evidence and run reversible reduction.
4. Validate source bytes, protected evidence, mappings, retrieval, integrity,
   readiness, and the reduced payload.
5. Construct a hashed pipeline-owned feature snapshot and reduced-package
   representation.
6. Run v2 exactly once over that validated package.
7. Emit the v1 gate and prepared v2 shadow result side by side.
8. Continue to enforce only the v1 gate.

The v2 scorer does not score the raw user prompt and does not emit a second
sufficiency score or product score delta. Evidence retention,
visible-versus-retrievable coverage, token change, transformations, restorations,
and warning changes are recorded as reduction diagnostics and bound into the
prepared-package identity.

## Integration surfaces

- `context-overflow gate`: unchanged v1 raw-source behavior; no v2 score.
- `context-overflow ask`: v1 gates the request; v2 reports one prepared-package score or an explicit unavailable result.
- Review receipt: carries the complete prepared v2 result and cited provenance.
- Automatic paste: keeps schema version 1 and adds an optional prepared-v2 summary; legacy state loads with the field absent.
- Preview: validates and displays the prepared v2 result.
- Case file: unchanged v1 schema and wire format.
- Evaluation: schema version 1 remains readable; its optional v2 field defaults to `null` for legacy reports and is populated for new prepared-package runs.
- Model-answer scoring: remains the independent `structured-causal-evidence-v1` eight-point rubric.

## Compatibility rules

- Do not rename or mutate `evidence-sufficiency-v1` or `evidence-gate-v1`.
- Do not add v2 fields to the v1 case-file format.
- Do not infer authorization, validation, provenance, trust, or target identity from prompt/source prose.
- Do not present a diagnostic composite as actionable when `effectiveVerdict` is `blocked` or `quarantined`.
- Keep external plugin receipts bounded and path-free; complete cited provenance remains inside the local review boundary.

## Promotion criteria

V2 may become enforcement authority only after:

- a labeled, versioned, multi-repository corpus exists;
- inter-rater agreement is reported;
- repository-held-out and forward-time validation is complete;
- false-action, abstention, risk-coverage, gate precision/recall, and monotonicity checks are acceptable;
- weight, knot, gate, cap, missingness, and profile sensitivity is documented;
- compatibility and rollback are approved.

Until then, weights and thresholds are expert priors.
