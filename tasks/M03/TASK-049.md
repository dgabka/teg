# TASK-049: An Agent with nothing to do is stopped, and new work resumes its Conversation

Status: ready
Dependencies: none

## Objective

The kernel stops a Specialist that has finished and closes its block. A send-back launches it again into the same Conversation and Workspace.

## Context

Implements: EXE-4. ARCHITECTURE "Agents": a stopped Agent's Conversation stays on disk, and a relaunch reuses the stored launch specification. HOST-4: one live process per Conversation. Pi emits `agent_settled` when it will not continue by itself. The kernel can already launch an existing Agent with a higher launch number, as it does for Chief.

Modules: `protocol`, `extension`, `kernel`, `record`, `daemon`.

## Scope

- The extension tells the kernel when Pi has settled.
- The kernel stops an Agent other than Chief once Pi has settled and the Agent has no running attempt, no ready Task and no unacknowledged message. An attempt runs until its commit is accepted or rejected.
- Stopping closes the block. The Agent counts as stopped once its launcher has disconnected, as in retirement.
- A message for a stopped Agent, or a Task that must go to it, launches it again. One that arrives during the stop waits for it to finish.
- Excluded: relaunching a lost process and reconnecting after a kernel restart (M6), and stopping a running attempt (M5).

## Acceptance criteria

- Agent integration: after its report the Specialist's block closes and status shows it stopped. After a send-back, the model request holds the earlier Conversation and the new instructions, and a second commit is accepted.
- Kernel logic: an Agent is not stopped while its commit is being copied. A message stored during a stop is delivered once, by the next launch.
- Chief is never stopped. The M2 scenario now finds the Specialist's block closed before acceptance.
- `teg accept` retires a stopped Agent and removes its Workspace.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
