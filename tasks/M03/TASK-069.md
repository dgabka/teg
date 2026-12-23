# TASK-069: The Planner starts on an Operation's planning Task

Status: ready
Dependencies: TASK-051, TASK-078

## Objective

When the Operation's checkout is ready, the kernel gives the planning Role a Task and launches its Agent in a Workspace. A failed or blocked outcome reaches the Director.

## Context

Implements: EXE-1 and EXE-10 for the planning Task. ARCHITECTURE step 2, and "Repositories": the Workspace branch is `teg/<operation>/<agent>`. GLOSSARY "Supervisor". Until now every Task belongs to Chief, and its Workspace branch is named after the Task.

Modules: `record`, `kernel`, `daemon`, `cli`.

## Scope

- The kernel creates the planning Task with Chief's instructions and the staffing. The Director supervises it.
- Its Agent belongs to the Operation and never gets a Task outside it. Its Workspace is at the start commit, on the Operation's branch for that Agent.
- The Task message asks the Agent to leave nothing uncommitted or untracked behind.
- A failed or blocked outcome, with its summary, reaches the Director and not Chief.
- `done` is refused for a planning Task. TASK-052 adds the Plan that completes it.
- `teg status` shows the Task under its Operation.
- An Operation with several repositories waits for TASK-075.

## Acceptance criteria

- Agent integration: the Planner reads the repository at its start commit and reports the Task blocked. The report appears in the Director's Conversation, and both Agents are then stopped.
- Kernel logic: Chief cannot send the planning Task back, and gets no notice about it.
- An idle Agent of the same Role from another Goal is not used.
- A failed checkout starts no planning Task.
- Stopping the kernel after the Workspace is created leads to one Agent and one block.

## Validation

Kernel-logic and command tests; Agent integration test on Linux.
