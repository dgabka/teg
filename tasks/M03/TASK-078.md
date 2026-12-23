# TASK-078: An attempt whose Agent settles without a report has failed

Status: ready
Dependencies: TASK-049

## Objective

When Pi settles and the Agent has not reported its Task's outcome, the kernel ends the attempt as failed and tells the Supervisor.

## Context

Implements: EXE-10. Without this, the attempt runs forever: its Agent is never stopped and its Task cannot be changed. A full context ends this way too, because compaction is cancelled and rotation is M4. Stall detection for a silent Agent is M6.

Modules: `kernel`, `record`, `extension`, `cli`.

## Scope

- A settled report from TASK-049 with a running attempt and no outcome ends that attempt as failed. The reason says that the Agent stopped without reporting, or that its run ended in an error.
- An outcome whose commit is still being copied counts as reported.
- The Supervisor is told, and `teg status` shows the reason. The Agent is then stopped.
- After a run that ended in an error, the next attempt of an Operation's Task goes to a new Agent, because the Conversation may be full. Otherwise the same Agent gets it.
- A send-back by Chief goes to the same Agent, as in M2.

## Acceptance criteria

- Agent integration: a scripted model answers its Task with text only. The attempt fails, Chief is told, the block closes, and a send-back resumes the Conversation.
- Agent integration: a model that reports a full context leads to a failed attempt with that reason.
- Kernel logic: a settled report that was sent before the Task message does not end the attempt.
- An outcome and a settled report in quick succession record the outcome.
- A failed attempt's late outcome is refused.

## Validation

Kernel-logic and extension tests; Agent integration test on Linux.
