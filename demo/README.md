# Context Overflow demos

Context Overflow sits between you and the model in GitHub Copilot. When you paste
a large developer capture, it holds the paste back, shows what the model is about
to receive, and lets you decide what goes.

## Capabilities

| Capability | What it does |
| --- | --- |
| **Workflow classification** | Routes each paste as `ci-failure` (explain a failure) or `bug-fix` (make a durable change), which selects the evidence the score requires. |
| **Token reduction** | Folds exact repeated lines and blocks, explicit success lines and separators; replaces pasted copies of attached files with a one-line reference (CQ-01). Protected evidence stays byte-exact, and every omission is reversible. |
| **Evidence scoring and missing evidence** | A deterministic Evidence Coverage score (observed failure, failure location, causal chain, completeness, consistency, run relevance, event order, failure-point resolution), the named files that are missing, and concrete next steps. Adding the right evidence raises the score for a stated reason. |
| **Model selection** | Suggests a fast model for routine, bounded work (unit tests for supplied code, commit messages, renames) and a deeper-reasoning model when the request weighs competing causes across services. Otherwise it keeps your model. |

Around those, the review panel:

- stops the intercepted turn, holds chat prompts and blocks tools until you
  decide;
- lets you edit the reduced prompt, **Attach files** like Copilot's "+"
  (workspace or upload; logs are sent as a reduced copy), or add terminal
  output, then rescore;
- sends exactly the prompt you approved, once, and gates later file edits by the
  score (denied when insufficient, cautioned when partial);
- reviews any later paste again.

## Demos

| Demo | Workflow | Classification | Reduction | Missing evidence -> better score | Model suggestion |
| --- | --- | --- | --- | --- | --- |
| [Demo 4 - React product list](demo%204%20-%20react%20product%20list/README.md) ([Stack Overflow](https://stackoverflow.com/questions/73608647/react-state-undefined-with-useeffect-and-usestate)) | bug-fix | ✓ | pasted copy -> reference | add stack trace 7.5% -> 33.5%, attach named file -> 48.5% | keep current; fast model for "write unit tests" |
| [Demo 3 - CI incident](demo%203%20-%20ci%20incident/README.md) | ci-failure | ✓ | ~61%, repeated blocks collapsed | attach the full log 65% -> 80% | deeper-reasoning model |
| [Demo 2 - pricing bug fix](demo%202%20-%20pricing%20bug%20fix/README.md) | bug-fix | ✓ | ~63% after "+" | attach the named test file (named list clears) | keep current |
| [Demo 1 - clipped CI capture](demo%201/README.md) | ci-failure | ✓ | - | add traces and source snapshots | - |

Suggested order for a live walkthrough: demo 4 (score climbing as evidence
arrives), then demo 3 (large CI log, reduction and a deeper model), then demo 2
(the "+" attachment and held prompts).

Open each demo's `workspace` folder as the Copilot project (demo 1: its own
folder; demo 4: a plain chat, no project). Numbers were measured with the
current plugin build; small differences are expected after changes.

## Known behaviour worth pointing out

- The named-file list includes every file the capture mentions, including files
  of suites that passed. Attach the files the failure stack names.
- A paste that contains source code is not reduced until that source is
  attached, with "+" before sending or with **Attach files** and a rescore.
- Python tracebacks (`File "app.py", line 10, in view`) and stacks whose first
  frame is a library frame do not yet resolve to a failure point, so adding a
  Python traceback raises the score less than a JavaScript or JVM stack does.
- Authoring tasks such as "write unit tests" are not failures, so their
  Evidence Coverage is low and file edits stay gated after sending.
