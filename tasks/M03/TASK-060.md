# TASK-060: The review-cycle Limit stops a Milestone until the user raises it

Status: ready
Dependencies: TASK-058

## Objective

When the last allowed round fails, the Operation stops at that Milestone and the user is told why. `teg raise-limit` allows more rounds.

## Context

Implements: GATE-9, LIM-1 and LIM-3 for review cycles, GOV-5 and GOV-6 for a loosened Limit, GOV-7. ADR 0017. Every round of Gates at a Milestone is one cycle, also after failed CI ([decision](../BACKLOG.md#decisions-1)). The Teg pane is M5, so the user is told in `teg status` and by Chief.

Modules: `protocol`, `record`, `kernel`, `daemon`, `cli`.

## Scope

- Each Milestone counts its rounds in the Record. Amending the Plan does not reset the count.
- When a round fails and the count has reached the Limit, the kernel dispatches no further Task of the Operation. The Director and Chief are told, and `teg status` names the Limit, the count and the failed Gates.
- `teg raise-limit GOAL CYCLES COMMIT...`, over the user socket, sets a higher Limit for this Operation. The commits are the stopped Milestone's heads, one for each repository, in any order. `teg status` prints the command with them.
- The raise is recorded with the user as its author, the old and the new Limit and its time. The Director is told, and fix Tasks start.
- Excluded: other Limits, and lowering one.

## Acceptance criteria

- Kernel logic: with a Limit of 2, a second failed round stops the Operation. A fix Task added then does not start until the Limit is raised.
- Adding, cancelling and splitting Tasks leaves the count unchanged. The next Milestone starts at zero.
- A raise is refused, with a reason, for a missing or different commit, a number not above the current Limit, and a Milestone that has not stopped. Repeating one changes nothing.
- No Agent command can raise a Limit.
- Protocol fixtures pass on Node and on Bun.

## Validation

Kernel-logic, protocol and command tests.
