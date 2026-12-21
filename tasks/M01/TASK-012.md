# TASK-012: `teg status` shows Tasks, Agents and accepted commits

Status: implemented
Dependencies: TASK-005, TASK-010

## Objective

`teg status` shows each Task's state and result commit, each Agent's state and the startup probe result.

## Context

Implements: ROADMAP M1 point 4. ADR 0008: the Record is inspected through `teg` and never edited directly.

Modules: `protocol`, `kernel` (the status query), `daemon` (the user socket), `cli`, `paths`, `probe`.

ARCHITECTURE "Components" and "Identity": `teg` uses a user socket, separate from the Agents' channel.

## Scope

- A user socket with a read-only status query.
- `teg status`, printing Tasks (state, Role, Agent, attempt, result commit), Agents (state, launch number) and the latest probe result.

Excluded: other `teg` commands, the Teg pane and ATT-3 (M5).

## Acceptance criteria

- After a Task is accepted, `teg status` shows it done, with its Agent and the result commit that the kernel repository holds.
- After a failed startup probe, `teg status` shows the failing checks.
- With no kernel running, `teg status` fails with a clear message. It never opens the Record itself.
- The probe finds the user socket unreachable from inside the sandbox.

## Validation

Kernel-logic test of the query; a command test against a kernel with a prepared Record; the probe's conformance test.
