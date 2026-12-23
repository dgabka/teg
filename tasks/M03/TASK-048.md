# TASK-048: Result and delivery belong to a Goal's work, not to its Task

Status: ready
Dependencies: none

## Objective

The Record keeps the result commit, the branch and the delivery state for each repository of a piece of work in a Goal. That work is a Task that Chief manages now, and an Operation from TASK-051. Behaviour does not change.

## Context

ARCHITECTURE "Record": a Task that Chief manages has its own result branch and delivery state, as an Operation has. Today the Goal names one Task, pushes, pull requests and forge Gate evidence are keyed by that Task, and a delivery is current only while the Task's latest attempt is done. An Operation has many Tasks, and one result and one delivery in each of its repositories (DLV-1).

Modules: `record`, `kernel`, `daemon`.

## Scope

- A migration moves the repository, Teg's checkout, base branch, start and result commits, delivery kind, pushes, pull requests and forge Gate evidence from the Task to an entry for each repository of the work. A Task that Chief manages has at most one. The Task keeps its Role, instructions, attempts and state.
- Delivery, forge Gate, waiver, acceptance and retirement commands act on the work, and find a delivery by its repository.
- Notices go to the Task's Supervisor, which is still always Chief.
- Excluded: the Operation itself, any protocol or `teg status` change, a second repository in use, and more than one piece of work in a Goal.

## Acceptance criteria

- The existing unit, integration and scenario tests pass with their expectations unchanged.
- Records written by M2 upgrade and continue: one with a ready Goal, one with a draft waiting for CI, one with a failed forge Gate, and one with a Task sent back. Events and foreign keys are intact.
- `teg status` prints the same for each of them before and after the upgrade.

## Validation

The full suite, and migration tests from M2 Records.
