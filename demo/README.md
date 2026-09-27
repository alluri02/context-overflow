# Context Overflow demos

Context Overflow sits between you and the model in GitHub Copilot. When you paste
a large developer capture, it holds the paste back, shows what the model is about
to receive, and lets you decide what goes.

These three demos use only supported, working behaviour. Every number in the
guides was measured with the current plugin build.

## Capabilities

| Capability | What it does |
| --- | --- |
| **Workflow classification** | Routes each paste as `ci-failure` (explain a failure) or `bug-fix` (make a durable change), which selects the evidence the score requires. |
| **Token reduction** | Folds exact repeated lines and blocks and explicit success lines, and replaces a pasted copy of an attached file with a one-line reference. Protected evidence stays byte-exact, and every omission is reversible. |
| **Evidence scoring and missing evidence** | A deterministic Evidence Coverage score, the files the failure names that you have not supplied, and concrete next steps. Adding the right evidence raises the score for a stated reason. |
| **Model selection** | Suggests a fast model for routine work such as unit tests for supplied code, and a deeper-reasoning model when the request weighs competing causes across services; otherwise it keeps your model. |

The review panel also stops the intercepted turn, holds chat prompts and blocks
tools until you decide; lets you edit the reduced prompt, **Attach files** like
Copilot's "+", or add terminal output, then rescore; sends exactly the approved
prompt once; and reviews any later paste again.

## Demos

| Demo | Workflow | Reduction | Missing evidence raises the score | Model suggestion |
| --- | --- | --- | --- | --- |
| [1 - React product list](1%20-%20react%20product%20list/README.md) ([Stack Overflow](https://stackoverflow.com/questions/73608647/react-state-undefined-with-useeffect-and-usestate)) | bug-fix | pasted copy -> reference (~600 -> ~370 prompt tokens) | add frames 28.5% -> 42%; attach the named files -> 100% | keeps your model; fast model for "write unit tests" |
| [2 - CI incident](2%20-%20ci%20incident/README.md) | ci-failure | ~61% (repeated blocks collapsed) | attach the full log 65% -> 80% | deeper-reasoning model |
| [3 - pricing bug fix](3%20-%20pricing%20bug%20fix/README.md) | bug-fix | ~65% once the source is attached with "+" | attach the named test file 90% -> 100% | keeps your model |

Suggested order: demo 1 (the score climbing as evidence arrives), demo 2 (a long
CI log, reduction and a deeper model), demo 3 (the "+" attachment
and held chat prompts).

Each guide keeps its original numbered steps. After adding evidence, click
**Use edited prompt and rescore** within that step to see the next score.

How to open each demo:

- Demo 1: a plain Copilot chat, not a project.
- Demos 2 and 3: open the demo's `workspace` folder as the Copilot project.
