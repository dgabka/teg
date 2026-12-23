# TASK-037: A Git failure in delivery or cleanup is reported and leaves the kernel running

Status: implemented
Dependencies: none

## Objective

When Git refuses to deliver a local branch or remove a Workspace, the kernel records why, shows it in `teg status` and keeps running, also after a restart.

## Context

Corrects BR-11 in [M02-batch-review.md](../../reviews/M02-batch-review.md). TASK-020, TASK-023; REC-9. Agents can write the refs and worktree entries of Teg's checkout, so either operation can fail because of what an Agent did.

Modules: `kernel`, `record`, `adapters/git`, `daemon`, `protocol`, `cli`.

## Scope

- `deliverBranch` returns a failure when Git cannot write the ref. The Goal stays open, status shows the failure, and delivery is retried after 30 seconds, as a push is.
- `removeWorkspace` returns the Workspace as kept, with the reason, when Git refuses to remove the worktree or its branch.
- Goal creation refuses a branch that conflicts, as a parent or child path, with a branch delivered earlier into Teg's checkout. Checkout preparation fails the Task when the remote has such a branch.
- A broken invariant, such as a commit missing from the kernel repository, still stops the kernel.

## Acceptance criteria

- Git: `docs/typo` after a delivered `docs`, and an Agent's branch below the Goal's branch, return a failure. Once the conflicting ref is gone, delivery succeeds.
- Git: a clean Workspace with an initialised submodule, a locked one, and one whose branch is checked out elsewhere are each removed or kept with a reason.
- Daemon: after each failure another Goal completes, and a restarted kernel starts.
- A remote holding `fix` fails a Task for `fix/typo` before an Agent launches.

## Validation

Git-layer, kernel-logic and daemon tests.
