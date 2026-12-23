# TASK-058: A failed Gate leads to fix Tasks and another round

Status: ready
Dependencies: TASK-055, TASK-057

## Objective

After a failed Gate the Director adds fix Tasks to the same segment, or repeats the failed Gates. Every Gate must pass at the new heads.

## Context

Implements: GATE-8, and GATE-3 for fix Tasks. ARCHITECTURE step 5, ADR 0014. TASK-055 adds Tasks to the current segment. A Gate can also fail without a fault in the work, for example through a test that is not reliable.

Modules: `protocol`, `kernel`, `record`, `extension`, `cli`.

## Scope

- A Task that the Director adds to the segment under verification is a fix Task. It starts only after the round has ended, whether the round passed or failed.
- When the fix Tasks are done, a new round starts at the current heads, with the Milestone's bases unchanged.
- After a new commit in any repository, every Gate runs again, in every repository it covers. Without one, only the Gates without a pass at these heads run again.
- A Director tool repeats the failed Gates without a fix, as a new round. It can carry a note, which TASK-059 passes on.
- The Record keeps every round with its commits and evidence. `teg status` shows the latest and the number of rounds.
- Excluded: the cap on rounds (TASK-060).

## Acceptance criteria

- Kernel logic: with two Gates, one failing, the fix commit makes both run again. A fix in one repository also repeats the Gates of the other.
- A fix Task added during a round that then passes is done, and a new round verifies its commit before the next segment starts.
- Repeating runs only the failed Gate, counts as a round, and a pass there passes the Milestone. It is refused while a round runs, while a fix Task is open, and when no Gate failed.
- Agent integration: a failing command Gate reaches the Director with its output file. The Director adds a fix Task, and the Engineer's commit passes the Milestone.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
