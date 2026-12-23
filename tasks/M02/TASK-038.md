# TASK-038: A send-back without a new commit keeps the delivered result

Status: implemented
Dependencies: none

## Objective

When a sent-back attempt ends done without a new commit, the commit delivered before remains the Goal's result, with its pull request and forge Gate.

## Context

Corrects BR-12 in [M02-batch-review.md](../../reviews/M02-batch-review.md). DLV-4, DLV-9, GOV-7; TASK-023, TASK-026, TASK-033, TASK-034. An attempt adds no new commit when it reports none or reports the current result commit. Sending a Task back clears a Gate that is still being read.

Modules: `kernel`, `record`.

## Scope

- A Goal delivered before the send-back becomes ready again at the same commit, for a pull request and for a local branch.
- A failed forge Gate stays failed, and can be rerun or waived.
- A Gate that was waiting or pending is read again, with its limits counted from the end of the attempt.
- A delivery still in progress, or stopped under DLV-8, continues or stays stopped.
- `teg accept` requires the delivered commit in each case, and status keeps showing it.

## Acceptance criteria

- Kernel logic, both with no commit and with the current one: a send-back from a ready pull request, a waived Gate, a failed Gate, a pending Gate and a delivered local branch each end as described.
- After a failed Gate, a rerun that passes makes the Goal ready, and so does a waiver.
- Acceptance without the delivered commit is refused.
- A Task that never delivered a commit still becomes ready with nothing to name.

## Validation

Kernel-logic tests with the fake Forge and Clock.
