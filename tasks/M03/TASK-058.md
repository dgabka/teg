# TASK-058: A failed Gate leads to fix Tasks and another round

Status: ready
Dependencies: TASK-055, TASK-057

## Objective

After a failed Gate the Director adds fix Tasks to the same segment. When they are done, every Gate must pass at the new heads.

## Context

Implements: GATE-8, and GATE-3 for fix Tasks. ARCHITECTURE step 5, ADR 0014. TASK-055 adds Tasks to the current segment.

Modules: `kernel`, `record`, `cli`.

## Scope

- A Task that the Director adds to the segment under verification is a fix Task. It starts only after the round has ended, so no verdict or command is overtaken.
- When the fix Tasks are done, a new round starts at the current heads, with the Milestone's bases unchanged.
- After a new commit in any repository, every Gate runs again, in every repository it covers. If the fix Tasks added no commit, only the Gates that failed run again.
- The Record keeps every round with its commits and evidence. `teg status` shows the latest and the number of rounds.
- While nothing is added, the Operation stays at the failed Milestone.
- Excluded: the cap on rounds (TASK-060).

## Acceptance criteria

- Kernel logic: with two Gates, one failing, the fix commit makes both run again. The Milestone passes only when both pass there. A fix in one repository also repeats the Gates of the other.
- A fix Task added while a Gate is still running waits for the round to end.
- A fix without a commit reruns only the failed Gate, and a pass there passes the Milestone.
- Tasks of the next segment do not start between rounds.
- Agent integration: a failing command Gate reaches the Director with its output file. The Director adds a fix Task, and the Engineer's commit passes the Milestone.

## Validation

Kernel-logic tests; Agent integration test on Linux.
