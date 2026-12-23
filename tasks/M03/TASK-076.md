# TASK-076: An Operation continues after a kernel restart

Status: ready
Dependencies: TASK-059, TASK-077, TASK-078

## Objective

After a kernel restart an Operation goes on: stopped Agents are launched for the work and messages that wait, and an attempt that the restart cut off counts as failed.

## Context

The launcher ends Pi when its channel closes, so a restart ends every Agent. The Record still shows the connected ones as running, and later messages wait for them forever. M6 lets Agents reconnect (HOST-2) and resumes a lost process within its attempt (REC-1).

Modules: `kernel`, `record`, `daemon`.

## Scope

- At start, the kernel closes the block of every Agent except Chief that the Record does not show as stopped or retired, and records it as stopped.
- An attempt without a reported outcome ends as failed, with the restart as its reason, and its Supervisor is told. An outcome that was reported is completed by its unfinished effect.
- A verdict attempt fails its Gate for that round, as in TASK-059. A command Gate runs again.
- The rules of TASK-049 and TASK-077 then launch each Agent that has something waiting.
- It applies to Tasks that Chief manages too, which can then be sent back.
- Excluded: reconnecting, and resuming an attempt (M6).

## Acceptance criteria

- Daemon: a restart with an idle Director connected loses nothing. The next notice reaches it in its Conversation.
- A restart during an Engineer's Task fails the attempt. The Director changes the Task, and the same Agent completes it in its Workspace, with its uncommitted files.
- A restart between a report and its acceptance accepts the Task once.
- A restart while a stop, a retirement or a launch is unfinished leaves one block per Agent at most.
- Chief is relaunched as in M2.

## Validation

Kernel-logic and daemon tests; Agent integration test on Linux.
