# TASK-059: Verdict Gates are decided by an Agent that wrote none of the work

Status: ready
Dependencies: TASK-058

## Objective

At each Milestone the kernel gives a Task to the Role of every verdict Gate, with the Gate's instructions. The Agent's verdict on all the Operation's repositories becomes the Gate's evidence.

## Context

Implements: GATE-5, and GATE-3 for verdict Tasks. ARCHITECTURE "Gates", verdict row. ADR 0014: the same reviewer can be resumed, and its new verdict covers the whole range. WALKTHROUGH step 5. A QA Gate's instructions can, for example, ask for the project's own tests and for a judgment on whether a failure existed before.

Modules: `protocol`, `record`, `kernel`, `extension`.

## Scope

- A round creates one verdict Task for each verdict Gate, supervised by the Director. Its message holds the Gate's instructions, the Goal's request, and each repository with its base and head.
- The Agent's Workspaces are at the heads. It must have no accepted commit in any range. If every Agent of the Role has one, the kernel launches another.
- The verdict Tasks of a round run side by side, and beside its command Gates.
- A Specialist tool reports accept or reject, with findings in both cases, only for a verdict attempt. The kernel takes the ranges from the Record, not from the Agent.
- In a later round the same Agent is resumed at the new heads and given the whole ranges.
- A rejection reaches the Director with its findings, in the notice of TASK-057. A verdict Task that is blocked or failed gives no evidence. The Director is told and can give it a new attempt.

## Acceptance criteria

- Kernel logic: an Agent with a commit in one repository's range is never given the verdict. A verdict from an earlier attempt is refused, and so is a commit.
- A verdict does not count after a fix in either repository.
- Agent integration: a reviewer and a QA Agent examine two repositories. The reviewer rejects, a fix is made, both give new verdicts in their own Conversations, and the Milestone passes.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
