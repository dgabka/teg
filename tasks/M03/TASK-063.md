# TASK-063: After failed CI, a fix passes every Gate again before it is pushed

Status: ready
Dependencies: TASK-058, TASK-062

## Objective

A failed forge Gate reaches the Director with the failing logs. Its fix Tasks go through the final Milestone's Gates again, and the new commit updates the same pull request. Fixes can be in any of the Operation's repositories.

## Context

Implements: DLV-4 and GATE-8 for Operations. ARCHITECTURE step 6, ADR 0023, WALKTHROUGH step 7. TASK-032 and TASK-033 have the failure notice and the rerun for Chief.

Modules: `protocol`, `kernel`, `record`, `daemon`, `extension`.

## Scope

- The failure notice and its log files go to the Director of an Operation instead of Chief.
- The Director can add fix Tasks to the final segment. Reading CI for the Operation's deliveries stops, and the Operation is running again.
- When they are done, a round starts at the new heads, as in TASK-058. When it passes, the kernel pushes each changed commit to its recorded branch, and reads CI again for all deliveries. Branches, titles and descriptions stay as reported.
- A repository that changes for the first time needs a branch, title and description, and the Director is asked for them.
- If the fix Tasks add no commit, the forge Gates of the delivered commits apply again, as after a send-back in M2.
- The Director can rerun failed CI jobs with Chief's existing tool, for its own Operation only.
- `teg waive GOAL COMMIT` waives the forge Gate of the delivery at that commit.

## Acceptance criteria

- Kernel logic: the fix commit is not pushed while a command or verdict Gate fails at it.
- CI results for the first commit do not mark the pull request ready after the fix.
- One pull request per repository exists after two deliveries. A repository without a fix is not pushed again.
- Another Operation's Director and Chief are refused the rerun.
- Agent integration, with two repositories: failed CI in one, a fix Task, passing Gates, a second push, passing CI and both pull requests ready, with the fake Forge.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
