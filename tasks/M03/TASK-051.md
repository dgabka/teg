# TASK-051: Chief starts an Operation, and its Director receives it

Status: ready
Dependencies: TASK-048, TASK-049, TASK-050

## Objective

Chief starts an Operation from a definition. The kernel launches its Director in a hidden block with the request, and what the Director escalates reaches Chief.

## Context

Implements: GOV-2 for predefined definitions. ARCHITECTURE "An Operation from start to finish", step 1, and "Commands and messages". DLV-1: an Operation can change several repositories. Today a repository's identity is its address as written, so the SSH, HTTPS and path forms of one repository count as three.

Modules: `protocol`, `record`, `kernel`, `daemon`, `extension`, `cli`.

## Scope

- A Chief tool, journaled as in TASK-024, creates a Goal holding one Operation: title, definition, instructions, and one or more repositories, each with the option to keep its result local. It gives no branch.
- The Operation stores a copy of its definition and is planning. Teg's checkout of each repository is prepared at the head of its default branch, as for a Task.
- The Director is launched without a Workspace. Its first message carries the title, instructions, repositories, staffing, Gates and Limit. A message that does not fit in a frame carries its long parts as files in the Agent's private directory.
- The kernel compares repositories by host and path, whatever the form of the address. Stored addresses and Teg's directories keep the form they have.
- Chief's reply and `teg status` name each command Gate that applies to none of the repositories.
- A Director tool escalates a text to Chief, as a notice.
- The kernel takes Director commands only from the Operation's own Director.
- `teg status` and Chief's read-only tool show the Operation, its state, repositories and Director. If one checkout fails, planning does not start, and Chief is told which.
- Excluded: Standing policy checks (M4), pausing and cancelling (M5).

## Acceptance criteria

- Agent integration: a prompt in Chief's tab starts an Operation in two repositories. The Director's model request holds the instructions, and its escalation appears in Chief's Conversation.
- Kernel logic: a replayed start creates no second Operation. An unknown definition, a refused title, oversized instructions, no repository, and one repository named twice in any two of the SSH, HTTPS and path forms each leave nothing recorded.
- The largest allowed request, definition and 20 repositories reach the Director complete.
- Editing the definition and restarting the kernel does not change the Operation's copy.
- Another Director, a Specialist and Chief are refused the Director's commands.

## Validation

Kernel-logic, protocol and command tests; Agent integration test on Linux.
