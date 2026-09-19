# Manufactured audit recordings

These files are **synthetic dashboard fixtures**, not captured user sessions.
Every manifest is `runMode: simulated-test`.

The dataset contains 15 recordings across September 10-16, 2026. It includes
acceptance, explicit configured-review rejection, cancellation, an evidence
update, a re-offer after a submission failure, unknown delivery, an unclosed
recording, an explicitly reported audit gap, model recommendations,
keep-current/unavailable advice, and accepted/rejected model decisions.

Model-selection records contain bounded result metadata and decision outcomes,
not prompts, responses, automatic routing, or claims of model quality.

The dashboard reads these JSON/JSONL files through its normal strict reader.
Changing a valid event changes the derived report; the UI does not substitute
hardcoded totals. Preparation records contain the same bounded
`ContextAssessment` metrics projection expected from real pipeline reviews.
Invalid or inconsistent records produce data-quality issues.

Session `00002711-0000-4000-8000-000000000000` is the metric contract's worked
example: 5 offers, 3 acceptances, 2 distinct accepted contexts, and 13,600
estimated reduced tokens.

The authoring implementation is `packages\observability\src\demo.ts`.
Regenerate into a new empty directory with its `writeDemoAudit` helper; it
intentionally refuses to replace an existing recording.

Never add real user data to this directory. Real recordings belong outside the
repository in the versioned `sessions\<auditSessionId>.session` layout.
