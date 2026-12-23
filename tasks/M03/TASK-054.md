# TASK-054: One Engineer works through the Plan's Tasks

Status: ready
Dependencies: TASK-053

## Objective

The kernel hands an accepted Plan's Tasks to an Agent of the named Role, one after another, and each accepted commit becomes the Operation's result in its repository.

## Context

Implements: EXE-1, EXE-8, GATE-3 for later segments, EXE-10 for the Director. EXE-6 now applies to the Operation's result commit in the Task's repository. ARCHITECTURE steps 3 and 4. Today an Agent is reused only for the Task it was launched for.

Modules: `kernel`, `record`, `adapters/git`, `daemon`.

## Scope

- Within the current segment, the kernel dispatches the next Task in Plan order whose dependencies are done. One Task of the Plan runs at a time in an Operation until M4.
- The Task goes to an idle or stopped Agent of its Role in this Operation. A new one is launched only when none can take it.
- Before the Task starts, each of the Agent's Workspaces is moved to the result commit of its repository. The move discards no uncommitted or untracked file. If Git refuses it, the Task goes to a new Agent and the old Workspace is kept.
- The message names the repository that the Task changes. A commit is accepted only there.
- The Director is told at once about a failed or blocked Task and a rejected commit. Completion is reported once per segment.
- An Operation whose definition has no Gates passes each Milestone when its segment is done. With Gates it waits there for TASK-057.

## Acceptance criteria

- Kernel logic: dependencies order the Tasks. No Agent holds two Tasks. No Task of the second segment starts early.
- Git: the second Task starts at the first Task's commit, also in a Workspace that was behind it. An untracked file survives the move.
- Stopping the kernel after the copy and before its record accepts the Task once.
- Kernel logic: a commit accepted in one repository leaves the result in the other unchanged.
- Agent integration: one Engineer completes a Task in one repository, then one in another that reads the first change, in one Conversation.

## Validation

Kernel-logic and Git-layer tests; Agent integration test on Linux.
