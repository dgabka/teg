# TASK-049: An Agent with nothing to do is stopped, and new work resumes its Conversation

Status: ready
Dependencies: none

## Objective

The kernel stops a Specialist that has finished and closes its block. A send-back launches it again into the same Conversation and Workspace.

## Context

Implements: EXE-4. ARCHITECTURE "Agents": a relaunch reuses the stored launch specification. HOST-4: one live process per Conversation. Pi emits `agent_settled` when it will not continue by itself. An acknowledged message is on disk, but the model may not have answered it yet.

Modules: `protocol`, `extension`, `kernel`, `record`, `daemon`.

## Scope

- The extension reports that Pi has settled only after it has acknowledged every message it received and Pi has settled after the last of them. The report says whether the run ended in an error.
- When the kernel sends a message, an earlier report no longer counts.
- The kernel stops an Agent other than Chief once it has settled, has no running attempt and has no message to deliver or acknowledge. An attempt runs until its commit is accepted or rejected.
- Stopping closes the block. The Agent is stopped once its launcher has disconnected.
- A message or a Task for a stopped Agent launches it again. One that arrives during the stop waits for it to finish.
- Excluded: a failed launch (TASK-077), an attempt without a report (TASK-078), a lost process (M6), and stopping a running attempt (M5).

## Acceptance criteria

- Agent integration: after its report the Specialist's block closes. After a send-back, the model request holds the earlier Conversation and the new instructions, and a second commit is accepted.
- An Agent without an attempt gets a message. It is not stopped before a slow answer ends, and is stopped after an immediate one.
- Kernel logic: an Agent is not stopped while its commit is copied. A message stored during a stop is delivered once.
- The M2 scenario finds the Specialist's block closed before acceptance. Chief is never stopped. `teg accept` retires a stopped Agent.

## Validation

Kernel-logic, protocol and extension tests; Agent integration test on Linux.
