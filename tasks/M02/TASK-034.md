# TASK-034: The user waives a failed forge Gate

Status: implemented
Dependencies: TASK-030

## Objective

`teg waive` waives the failed forge Gate at a Goal's delivered commit. The kernel records the waiver and marks the pull request ready, and the Goal becomes ready.

## Context

Implements: GOV-6 and GOV-7 for forge Gate waivers, and the waiver option of DLV-4. ADR 0017. Waivers that a user's grant lets a Supervisor make are M3 and M4. Backlog M2 scope: Chief asks the user for a waiver in conversation.

Modules: `protocol`, `record`, `kernel`, `daemon`, `cli`.

## Scope

- `teg waive GOAL COMMIT` over the user socket.
- Accepted only when COMMIT is the Goal's current delivered commit and its forge Gate has failed. Otherwise rejected with a reason: another commit, a Gate that is waiting, pending or passed, or one already waived.
- The waiver is recorded with the user as its author and its time. An effect marks the pull request ready as TASK-029 does, and the Goal becomes ready, which TASK-025's notice tells Chief.
- `teg status` shows the waiver.

## Acceptance criteria

- Kernel logic: each rejected case changes nothing, and a waiver applies once. After a send-back and a new delivery, the old waiver does not cover the new commit.
- No Agent command can waive a Gate.
- Command test against a kernel with a prepared Record: a waiver, and a rejection with its reason.
- Protocol fixtures pass on Node and on Bun.

## Validation

Kernel-logic, protocol and command tests.
