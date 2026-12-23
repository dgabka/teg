# TASK-059: Verdict Gates are decided by an Agent that wrote none of the work

Status: ready
Dependencies: TASK-058

## Objective

At each Milestone the kernel gives a Task to the Role of every verdict Gate, with the Gate's instructions. The Agent's verdict on all the Operation's repositories becomes the Gate's evidence.

## Context

Implements: GATE-5, and GATE-3 for verdict Tasks. ARCHITECTURE "Gates", verdict row. ADR 0014: the same reviewer can be resumed. WALKTHROUGH step 5. A QA Gate can, for example, ask for the project's own tests and whether a failure existed before.

Modules: `protocol`, `record`, `kernel`, `extension`.

## Scope

- A round creates one verdict Task for each verdict Gate, supervised by the Director. Its message holds the Gate's instructions, the Goal's request, each repository with its base and head, and any note from TASK-058, marked as the Director's. Long parts are files, as in TASK-051.
- Its Agent has no accepted commit in any range, and a clean Workspace at each head (TASK-073). An earlier Agent of the Gate is resumed if it qualifies. Otherwise another is launched.
- The verdict Tasks of a round run side by side, and beside its command Gates.
- A Specialist tool reports accept or reject, with findings in both cases, only for a verdict attempt. The kernel takes the ranges from the Record. `done` with the ordinary outcome tool is refused.
- An attempt that ends without a verdict fails its Gate for that round, with the reason.
- The Director gets all findings in the notice of TASK-057. It cannot change or cancel a verdict Task, nor its Role or instructions.

## Acceptance criteria

- Kernel logic: an Agent with a commit in one repository's range never gets the verdict. A commit with a verdict is refused.
- A QA Agent that left an edited file is not resumed, and a new one tests the head.
- A blocked QA Agent ends the round. A fix Task, a repeat with a note and TASK-061's waiver each lead on.
- The largest allowed instructions and request reach the Agent.
- Agent integration: a reviewer and a QA Agent examine two repositories. The reviewer rejects, a fix is made, both give new verdicts in their own Conversations, and the Milestone passes.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
