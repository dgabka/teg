# TASK-061: The user waives a failed command or verdict Gate

Status: ready
Dependencies: TASK-059, TASK-060

## Objective

`teg waive` waives a failed Gate at a Milestone's heads. When every other Gate holds there, the Milestone passes.

## Context

Implements: GOV-5, GOV-6 and GOV-7 for command and verdict Gates. ADR 0014: a waiver is the only alternative to evidence. ADR 0017. TASK-034 has the waiver of the forge Gate, `teg waive GOAL COMMIT`.

Modules: `protocol`, `record`, `kernel`, `daemon`, `cli`.

## Scope

- `teg waive GOAL COMMIT... --gate NAME`, with the Gate's name from the definition and the Milestone's head in each repository, in any order. Without `--gate` it waives the forge Gate of one delivered commit, as before.
- Accepted only when the commits are the heads of the current Milestone, its round has ended and the Gate failed there, with or without a verdict.
- The waiver is recorded with the user as its author, and its time. It holds for that Gate at those commits only.
- When every Gate at the heads has passed or been waived and no Task of the segment is open, the Milestone passes. The Director is told.
- A waiver also applies at a Milestone that the review-cycle Limit has stopped.
- `teg status` prints the command for each failed Gate, and shows a waiver in place of the failure.

## Acceptance criteria

- Kernel logic: with two failed Gates, one waiver does not pass the Milestone and the second does.
- After a fix commit in either repository, the waived Gate runs again.
- Refused with a reason, changing nothing: a missing or different commit, an unknown Gate, a round still running, and a Gate that passed or is already waived.
- No Agent command can waive a command or verdict Gate.
- Command test against a kernel with a prepared Record: a waiver, a rejection, and the unchanged forge Gate form.
- Protocol fixtures pass on Node and on Bun.

## Validation

Kernel-logic, protocol and command tests.
