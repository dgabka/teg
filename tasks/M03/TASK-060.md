# TASK-060: The review-cycle Limit stops a Milestone until the user raises it

Status: ready
Dependencies: TASK-058

## Objective

When a Milestone needs another round and has used all it is allowed, the Operation stops there and the user is told why. `teg raise-limit` allows more rounds.

## Context

Implements: GATE-9, LIM-1 and LIM-3 for review cycles, GOV-5 and GOV-6 for a loosened Limit, GOV-7. ADR 0017. Every round of Gates at a Milestone is one cycle, also after failed CI ([decision](../BACKLOG.md#decisions-1)). The Teg pane is M5, so the user is told in `teg status` and by Chief.

Modules: `protocol`, `record`, `kernel`, `daemon`, `cli`.

## Scope

- Each Milestone counts the rounds it has started. Amending the Plan does not reset the count, and no round starts beyond the Limit.
- With the count at the Limit, the Milestone stops when its round fails, or when the round passes but the segment has open Tasks. TASK-063 adds failed CI.
- While it is stopped, no Task of the Operation starts. The Director and Chief are told, and `teg status` names the Limit, the count and the cause.
- `teg raise-limit GOAL CYCLES COMMIT...`, over the user socket, sets a higher Limit for this Operation. The commits are the Milestone's heads, one for each repository, in any order. `teg status` prints the command with them.
- The raise is recorded with the user as its author, both Limits and its time. The Director is told, and waiting fix Tasks start.
- Excluded: other Limits, and lowering one.

## Acceptance criteria

- Kernel logic: with a Limit of 2, a second failed round stops the Operation. A fix Task added then starts only after a raise, and repeating the Gates is refused until then.
- A Task added during the last allowed round, which passes, also stops it.
- Adding, cancelling and splitting Tasks leaves the count unchanged. The next Milestone starts at zero.
- A raise is refused, with a reason, for a missing or different commit, a number not above the current Limit, and a Milestone that has not stopped.
- No Agent command can raise a Limit.
- Protocol fixtures pass on Node and on Bun.

## Validation

Kernel-logic, protocol and command tests.
