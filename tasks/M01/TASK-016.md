# TASK-016: The outcome tool returns the kernel's verdict

Status: implemented
Dependencies: none

## Objective

`report_task_outcome` tells the model whether the kernel applied or rejected its report, and why. A rejected report can be corrected and reported again.

## Context

Corrects BR-01 in [M01-batch-review.md](../../reviews/M01-batch-review.md). TASK-011; ARCHITECTURE "Commands and messages".

Modules: `protocol`, `kernel`, `daemon`, `extension`.

The tool returns as soon as the journaled report is written to the descriptor. `report-receipt` says only `applied` or `rejected`, and the extension logs a rejection to Pi's stderr. Every rejection of a report is `invalid-message`. A rejected report leaves the attempt unreported, so the kernel accepts a corrected one with a later sequence number.

## Scope

- A rejected `report-receipt` names its reason. The reasons tell the model which rule failed, distinguishing at least: the attempt is not this Agent's current attempt, `done` on a repository Task has no commit, and the attempt has already been reported.
- While the channel is connected, the tool waits for the receipt of its own sequence number. An applied receipt returns success. A rejected one returns a tool error with the reason.
- Receipts are handled while a delivered message waits to be persisted, so a waiting tool cannot stall the channel.

Excluded: telling the Agent about a rejected copy (M3), replay while the kernel is down (M6).

## Acceptance criteria

- Protocol: a rejected receipt names its reason, and the fixtures pass on Node and on Bun.
- Extension, on Bun: the tool resolves only after its receipt, with success for `applied` and an error carrying the reason for `rejected`.
- Kernel logic: a rejected report leaves the attempt unreported and the Record unchanged.
- Agent integration: the scripted model reports `done` without a commit, receives the rejection, reports again with the commit, and the Task is done at that commit.

## Validation

Protocol, extension and kernel-logic tests, and the Agent integration test inside `nix develop` on Linux.
