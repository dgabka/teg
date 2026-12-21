# TASK-017: `teg status` shows the current attempt's outcome

Status: implemented
Dependencies: none

## Objective

`teg status` shows why an assigned Task is not progressing: the result its current attempt reported, and the outcome of the kernel's copy.

## Context

Corrects BR-02 in [M01-batch-review.md](../../reviews/M01-batch-review.md). TASK-010, TASK-011, TASK-012; ADR 0008.

Modules: `protocol`, `record`, `kernel`, `cli`.

A `blocked` report, or a copy rejected as `missing-commit` or `not-descendant`, leaves the Task `assigned` and its Agent `working`. The attempt's reported result and outcome are in the Record but not in the status reply.

## Scope

- The status reply carries, for each Task, its current attempt's reported result and outcome.
- `teg status` prints them on the Task's line.

Excluded: sending the Agent back to update (M3), notices to the Supervisor (M2).

## Acceptance criteria

- Kernel logic: after a `blocked` report, status shows the Task `assigned` with that outcome; after a rejected copy, with `missing-commit` or `not-descendant`; after acceptance, `done` with its result commit, as now.
- `teg status`, run against a kernel with a prepared Record, prints the outcome.
- Protocol fixtures for the extended reply pass on Node and on Bun.

## Validation

Kernel-logic, protocol and command tests.
