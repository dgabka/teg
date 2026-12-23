# TASK-026: Chief sends a Task back to its Agent

Status: implemented
Dependencies: TASK-024

## Objective

Chief gives a Task whose attempt has ended a new attempt, by the same Agent in the same Workspace, with new instructions. The Goal returns to open until the new result is delivered.

## Context

Implements: DLV-9 for reopening, and the send-back option of DLV-4. ARCHITECTURE "Commands and messages": Chief can send a Task it manages back to its Agent. Backlog M2 decisions: no cap on send-backs before the retry Limit in M6. EXE-6: the new commit must build directly on the current result commit.

Modules: `protocol`, `record`, `kernel`, `daemon`, `extension`.

## Scope

- A Chief tool, journaled as in TASK-024, naming the Task and the instructions for the next attempt.
- Allowed once the Task's latest attempt has ended: done, failed, blocked, or with its commit rejected. Rejected while an attempt is running, for a Task without an attempt, after the Goal is accepted, and when that attempt's Agent has stopped.
- The new attempt goes only to the Agent of the latest attempt. While that Agent is not connected, the Task waits for it.
- The Task message carries Chief's instructions, and the Goal returns to open.
- The next accepted commit is delivered as before, and the Goal's branch moves to it.

## Acceptance criteria

- Kernel logic: a ready Goal returns to open when its Task is sent back, and is ready again once the new commit is accepted and delivered.
- A sent-back Task is never assigned to another Agent, even when an idle Agent of the same Role is connected.
- Each rejected case leaves the Record unchanged.
- Agent integration: the Specialist receives the new instructions in its Conversation and reports a second commit, which becomes the result.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
