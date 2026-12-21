# TASK-014: Give the kernel a Task and run M1 end to end

Status: implemented
Dependencies: TASK-005, TASK-008, TASK-011, TASK-012, TASK-013

## Objective

The user gives the kernel a Task through a development-only `teg` command, and the Task ends as an accepted commit that `teg status` shows.

## Context

Implements: the ROADMAP M1 demonstration and exit, which includes one manual run with a real model.

Modules: `cli`, `protocol`, `kernel`, `daemon`, `adapters/host-rex`; the scenario test in `tests/scenarios/`.

Decided in [M01-plan-review.md](../../reviews/M01-plan-review.md): M1 gives the kernel a Task with a development-only `teg` command, which M2 retires or hides. ARCHITECTURE "Agents": Teg creates and owns a Rex session named `teg`, which holds Agents' hidden blocks and, from M2, Chief's tab and the Teg pane.

## Scope

- A development-only `teg` command that sends the create-Task command (TASK-003) over the user socket, with the Task's Role, repository, instructions and starting commit. The README marks it as development-only.
- The kernel creates the Rex session `teg` when it does not exist, and creates every Agent's hidden block there.
- Starting the kernel in the foreground. The supervised service is M6.
- README: configure Teg, start the kernel, give a Task and read `teg status`.
- A scenario test with the scripted model.

## Acceptance criteria

- Kernel logic, with the fake Host: the kernel creates the `teg` session once, reuses it, and creates every Agent's block in it.
- Scenario: with a private Rex server, a temporary home and Pi profile and a local bare repository, a Task given through the development command leads to a hidden block in the `teg` session, a sandboxed Pi, the Task at the scripted endpoint, a commit in the Workspace, an outcome report, acceptance into the kernel repository and the commit in `teg status`.
- Scenario: with a failing startup probe, the Task launches nothing and `teg status` says why.
- The full suite passes, and no test touches the user's Rex server, Pi profile, checkouts or forge accounts.
- Manual, at milestone acceptance: one run with a real model, following the README, with its result recorded in the backlog.

## Validation

Kernel-logic and scenario tests, the full suite and the manual run.
