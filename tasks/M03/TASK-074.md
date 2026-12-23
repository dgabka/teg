# TASK-074: An Operation's pull requests become ready together, and one that is stuck has a way on

Status: ready
Dependencies: TASK-062

## Objective

The kernel marks an Operation's pull requests ready only once the forge Gate of each holds. When one cannot be delivered, the Director and Chief learn why and can continue.

## Context

Implements: DLV-4 and DLV-8 for Operations, ADR 0023. Today a Gate that passes marks its pull request ready at once. A push that found an unknown commit is never tried again, and a pull request that the user closed is tried every 30 seconds. ADR 0015: the kernel does not replace a closed one by itself.

Modules: `protocol`, `record`, `kernel`, `daemon`, `extension`, `cli`.

## Scope

- A pull request waits as a draft until the forge Gate of every one has passed, been waived or does not apply.
- CI of a waiting one is still read. If its results change, its Gate is pending or failed again. A run that starts after the Gate had passed gets a completion limit of its own. A waived Gate stays waived.
- Marking them ready is repeated until all are. The Goal is ready only then.
- A stopped push and a closed pull request are reported once to the Director and Chief, with the reason.
- A Director tool delivers again in one repository, on the same branch after a repair, or on a new branch. A new branch gets a new pull request, and the old branch and pull request are left alone. A pull request that the user reopens continues without it.

## Acceptance criteria

- Kernel logic: with two pull requests, passing CI in one marks neither ready. One without CI and one waived wait too.
- A passed Gate whose CI fails while it waits is reported as failed. A new run three hours after delivery does not fail at once.
- If the second of two calls to mark them ready fails, the Goal stays open and a later try completes it.
- After a stopped push, delivery on a new branch and on the repaired one each succeed. The kernel overwrites no commit that it did not push.
- A pull request closed and reopened, and one replaced through a new branch, each lead to a ready Goal.

## Validation

Kernel-logic, daemon and protocol tests, with the fake Forge.
