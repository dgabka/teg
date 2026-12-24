# TASK-072: Branches and delivery belong to a Goal's work, not to its Task

Status: ready
Dependencies: TASK-048

## Objective

Branches, pushes, pull requests and forge Gate evidence use the entry that TASK-048 made for each repository. Acceptance consults those entries for delivered commits, if any. Retirement belongs to the Goal's work and does not depend on a repository entry, Task or attempt. Behaviour does not change.

## Context

ARCHITECTURE "Record": a Task that Chief manages has its own delivery state, as an Operation has. Today the branch and its reservation are on the Goal. Deliveries, their events and retirements require a Task, forge failures an attempt, and a delivery is current only while the Task's latest attempt is done. An Operation's delivery and its Director have neither.

Modules: `record`, `kernel`, `daemon`.

## Scope

- A migration moves the branch, its reservation, the delivered checkout, branch deliveries, pushes, pull requests, CI reads, reruns, logs and waivers to the entry.
- Delivery events, forge failures and retirements can exist without a Task or an attempt.
- Whether a delivery is current depends on the state and result of the work.
- Notices go to the Supervisor of the work, which is still always Chief.
- Excluded: the Operation, and any protocol change.

## Acceptance criteria

- The unchanged expectations of TASK-048 hold here too.
- These Records upgrade and continue, with the fixtures of TASK-048: a ready local branch, a branch delivery to retry, an accepted Goal, unfinished retirements with and without a repository, a kept Workspace, a push to retry, a stopped push, a draft waiting for CI, a pull request to return to draft, a failed forge Gate, a requested rerun, logs not yet fetched, and a waiver.
- After the upgrade no push, pull request or rerun is repeated.
- `teg status` prints the same for each before and after. Foreign keys are intact.

## Validation

The full suite, and the migration tests.
