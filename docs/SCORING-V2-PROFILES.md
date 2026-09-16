# Scoring v2 Profile Rubrics

All profiles use the ten criteria and quarter-step values defined in `SCORING-V2-SPEC.md`. The lists below are evidence requirements, not keywords that automatically earn credit. Providers accept normalized pipeline facts, exact evidence identities, and validated attestations.

## Test failure

- Failing test identity and raw output
- Expected versus actual behavior
- Exact command, flags, filters, and seed
- Test, system under test, fixtures, and configuration
- Revision, runtime, and environment
- Fail-to-pass and pass-to-pass validation bound to the same target
- Optional N/T; H is predeclared not applicable

## Runtime exception

- Exception type and message
- Complete, correlated cause chain
- Relevant frames and exact source around those frames
- Triggering input
- Runtime, configuration, and dependencies
- Artifact/revision identity
- Correlated logs and traces
- V/N/T optional; H is predeclared not applicable

An exception elsewhere—even in the same combined log—does not close a causal edge without a trusted relationship fact.

## Build or CI failure

- Exact command and flags
- First meaningful diagnostic and source span
- Toolchain and dependency versions
- Workflow, job, matrix, and runner
- Run, attempt, SHA, and artifact identity
- Fixed validation bound to the same target
- N/T optional; H is predeclared not applicable

## Operational incident

- Service, environment, and unambiguous time
- Impact
- Trace/span/request identifiers
- Timestamped logs and metrics
- Topology and deployment changes
- Trigger plus known-good/known-bad contrast
- Mitigation and recovery evidence
- V/N/T/H optional

## Source diff review

- Requirement and rationale
- Base, head, and merge-base
- Complete file inventory, diff, and relevant source
- Interface, schema, permission, and data-access impact
- Tests and scans bound to head
- Security analysis
- R/E/N/H optional

## Implementation request

- Acceptance criteria
- Target repository, revision, and scope
- Interfaces, types, and configuration
- Constraints and non-goals
- Migration and rollback
- Validation strategy and executed current validation
- Security and permission implications
- D/R/E/N/H optional

## Explanation

- Explicit question and audience
- Authoritative sources
- Version/revision identity
- Relevant source and tests
- Claim-to-source mapping
- Contradictions and uncertainty
- High evidence density
- R/E/V/N/H optional

## Continue-work handoff

- Repository, ref, and worktree
- Completed versus remaining work
- Changed and uncommitted files
- Decisions and rationale
- Tests, commands, and results
- Blockers
- Next safe action
- Owner and approval state
- D/R/C/E/N/T optional

Ordinary summaries select the explanation profile. The handoff profile is selected only by an explicit profile or explicit continuation/handoff task metadata.
