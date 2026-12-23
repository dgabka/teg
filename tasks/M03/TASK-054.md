# TASK-054: One Engineer works through the Plan's Tasks

Status: ready
Dependencies: TASK-053, TASK-073

## Objective

The kernel hands an accepted Plan's Tasks to an Agent of the named Role, one after another. Each accepted commit becomes the Operation's result in its repository.

## Context

Implements: EXE-1, EXE-8, GATE-3 for later segments, EXE-10 for the Director, DLV-10 for commits, and EXE-6 for the Operation's result in the Task's repository. ARCHITECTURE steps 3 and 4. Today an Agent is reused only for the Task it was launched for.

Modules: `kernel`, `record`, `daemon`.

## Scope

- Within the current segment, the kernel dispatches the next Task in Plan order whose dependencies are done. One Task of the Plan runs at a time in an Operation until M4.
- While a Task that failed, was blocked or had its commit rejected waits for the Director, no other Task of the Operation starts.
- The Task goes to a stopped Agent of its Role in this Operation, after each of its Workspaces is moved to the result commit there (TASK-073). If one is refused, another Agent takes the Task, launched if there is none. The refused Workspace stays as it is, and status shows it.
- The message names the repository that the Task changes. A commit is accepted only there.
- M2's commit checks also refuse the IDs of Operations.
- The Director is told at once about a failed or blocked Task and a rejected commit. Completion is reported once per segment.
- Without Gates in its definition, an Operation passes each Milestone when its segment is done. With Gates it waits for TASK-057.

## Acceptance criteria

- Kernel logic: dependencies order the Tasks. No Agent holds two. No Task of the second segment starts early.
- With one Task blocked and an independent one ready, nothing starts and no Workspace moves.
- An Engineer that leaves an untracked file does not get the next Task.
- A commit message with the Operation's ID is rejected.
- Stopping the kernel after the copy and before its record accepts the Task once.
- Agent integration: one Engineer completes a Task in one repository, then one in another that reads the first change, in one Conversation.

## Validation

Kernel-logic tests; Agent integration test on Linux.
