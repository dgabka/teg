# TASK-048: Repositories and results belong to a Goal's work, not to its Task

Status: ready
Dependencies: none

## Objective

The Record keeps the checkout, base and result commit for each repository of a piece of work in a Goal. That work is a Task that Chief manages now, and an Operation from TASK-051. Behaviour does not change.

## Context

ARCHITECTURE "Record" and "Repositories": an Operation has one result commit in each of its repositories. Today each Task holds its own. TASK-072 then moves branches and delivery. Unfinished effects hold the Task ID in stored JSON, and the Record has no migration tests yet.

Modules: `record`, `kernel`, `daemon`.

## Scope

- A migration moves the repository, source, Teg's checkout, Git identity, base branch, start commit, result commit and delivery kind from the Task to an entry for each repository of the work. A Task that Chief manages has at most one.
- The Task keeps its Role, instructions, attempts and state.
- Preparing a checkout, creating a Workspace and accepting a commit use the entry. Accepting still records the result and the Task's completion in one transaction.
- Migration fixtures are Records written by the kernel at `4b0b5ac`, kept as SQL text.
- Excluded: branches, deliveries, acceptance and retirement (TASK-072), the Operation, and any protocol change.

## Acceptance criteria

- Status output, events, and Git and forge calls are the same as before in every existing test. Tests that read the moved fields from the Record may change.
- These Records upgrade and continue: a checkout still to fetch, a failed checkout, a Workspace still to create, a commit still to copy, a Task sent back, and a Task without a repository.
- `teg status` prints the same for each before and after the upgrade. Foreign keys are intact.

## Validation

The full suite, and the migration tests.
