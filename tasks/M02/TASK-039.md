# TASK-039: A failed CI read is shown and never fails the forge Gate

Status: implemented
Dependencies: none

## Objective

A CI read that returns an error is recorded, shown in `teg status` and retried. It is not evidence that CI is missing or unfinished.

## Context

Corrects BR-13 in [M02-batch-review.md](../../reviews/M02-batch-review.md). GATE-7, GATE-11; TASK-028's rule for failed forge calls; TASK-030.

Modules: `kernel`, `record`, `protocol`, `cli`.

## Scope

- An error keeps the Gate's state, records the error and schedules the next read after 30 seconds. The next successful read clears it.
- A time limit fails the Gate only on a successful read made at or after the limit.
- An error does not count as one of the two matching reads, and does not discard the earlier one.
- `teg status` shows the Gate's state together with the read error.

## Acceptance criteria

- Kernel logic, fake Forge and Clock: errors past the 10-minute limit leave the Gate waiting. A later read with passing results leads to a pass, and one with no results fails the Gate.
- An error at the 2-hour limit does not fail the Gate. A following read with a pending result does.
- Status shows the error, also after a restart, and drops it after a successful read.

## Validation

Kernel-logic and protocol tests with the fake Forge and Clock.
