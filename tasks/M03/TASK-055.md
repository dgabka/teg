# TASK-055: The Director amends an accepted Plan

Status: ready
Dependencies: TASK-054

## Objective

The Director changes the Tasks of a running Plan, including one that failed or was blocked, and the kernel continues with the amended Plan.

## Context

Implements: EXE-9. EXE-12, under which a change to a running Task waits until its Agent has stopped, is M5. ADR 0012: when a Task fails, the Director decides, for example by moving it to a stronger Role. ADR 0009: a follow-up goes to the Agent that did the Task.

Modules: `protocol`, `record`, `kernel`, `extension`.

## Scope

- A Director tool applies a list of changes as a whole or not at all: add a Task to the current or a later segment, add a segment, change a Task's Role, repository, instructions, dependencies or position, and cancel a Task. Splitting is cancelling and adding.
- The amended Plan passes the checks of TASK-052.
- Changing a Task whose attempt failed, was blocked or had its commit rejected gives it a new attempt: by the same Agent if the Role is unchanged, by an Agent of the new Role otherwise. The same Agent's Workspaces are not moved, so that it can correct its commits and continue uncommitted work. TASK-078 says when a new Agent is needed.
- A Task that is done or has a running attempt cannot be changed. Neither can a segment whose Milestone has passed, apart from the final one, which TASK-062 opens again.
- A segment is done when each of its Tasks is done or cancelled. Cancelled Tasks count as its Tasks, so a segment can end with none done, and its Milestone is still verified.
- The Record keeps every version of the Plan.

## Acceptance criteria

- Kernel logic: each change takes effect in the next dispatch. One invalid change in a list leaves the Plan as it was.
- Cancelling a Task that a remaining Task depends on is rejected, unless the list also changes that dependency.
- After a commit is rejected for its message, the same Agent amends it and the new commit is accepted, although another Task was ready.
- Cancelling the only open Task of a segment is accepted, and the segment is done.
- A replayed amendment applies once.
- Agent integration: an Engineer reports a Task blocked. The Director changes its instructions, and the same Conversation completes it.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
